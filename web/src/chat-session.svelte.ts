import { createChatWriter } from '#shared/chat-save.js';
import { untrack } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';
import { toast } from 'svelte-sonner';
import { chatRow } from '../../shared/contracts/responses.ts';
import { api, postChat, readChat } from './api.ts';
import { ownerName, type ChatRows, type Target } from './chat.ts';
import type { PreparedChat } from './generation.ts';
import type { Connection } from './connection.svelte.ts';

// Keep only in-flight or failed saves. Reopening one must never start another writer from an older revision.
const unsaved = new SvelteMap<string, ChatSession>();

function chatKey({ file, group, avatar = '' }: Target) {
    return JSON.stringify([file, group, avatar]);
}

export function hasUnsavedChats(target?: Target) {
    return target ? unsaved.has(chatKey(target)) : unsaved.size > 0;
}

export async function finishChats() {
    for (const chat of unsaved.values()) chat.controller?.abort();
    await Promise.all([...unsaved.values()].map((chat) => chat.pending));
    return !hasUnsavedChats();
}

export async function loadChat(target: Target, signal: AbortSignal, connection: Connection) {
    const { file, group, avatar = '' } = target;
    const key = chatKey(target);
    // Starting or finishing a save must not cause the active page to reload.
    const current = untrack(() => unsaved.get(key));
    if (current) return current;

    if (group) {
        const rows = await api('POST /api/chats/group/get', { body: { id: file }, signal });
        if (!rows.length) throw new Error('Chat unavailable');
        const first = rows[0];
        // Some old group chats start directly with a message.
        if (!('mes' in first) && ('chat_metadata' in first || 'character_name' in first || 'user_name' in first)) {
            rows.shift();
        }
        return new ChatSession(key, file, ownerName(avatar, group), rows);
    }

    const writer = createChatWriter({
        getHeaders: () => ({}),
        readChat,
        post: (path, body, options) => postChat(path, body, { ...options, signal: options.signal ?? signal }),
        onConflict: () => {
            throw new Error('This chat changed elsewhere. Copy your unsaved messages before reloading.');
        },
    });
    const destination = { avatar_url: avatar, file_name: file };
    const { header, fresh, messages } = await writer.loadChatFile(destination);
    signal.throwIfAborted();
    if (fresh) throw new Error('Chat unavailable');
    const parsed = chatRow.safeParse(header).data;
    const character = parsed?.character_name;
    const name = character && character !== 'unused' ? character : ownerName(avatar);
    const metadata = parsed?.chat_metadata;
    if (
        !avatar ||
        !metadata ||
        (!messages.length && !metadata.integrity) ||
        (metadata.integrity != null && typeof metadata.integrity !== 'string')
    ) {
        return new ChatSession(key, file, name, messages);
    }

    const first = chatRow.safeParse(messages[0]).data;
    const display = first?.extra?.display_text;
    const override = typeof display === 'string' && display;
    const greeting = override || first?.mes;
    let visibleGreeting: ChatRows[number] | undefined;
    // Both legacy <USER> markers and brace macros go through the same engine.
    if (first && !first.is_user && !first.is_system && greeting && /<|\{\{/.test(greeting)) {
        try {
            const { expandGreeting } = await import('./new-chat.ts');
            await connection.loading;
            if (!connection.settings) throw new Error('Could not load settings.');
            const text = await expandGreeting(avatar, connection.settings, metadata, messages, greeting, file, signal);
            // A translation or other display override must never replace the text sent or saved.
            if (override) visibleGreeting = { ...first, extra: { ...first.extra, display_text: text } };
            else messages[0].mes = text;
        } catch {
            signal.throwIfAborted();
            const chat = new ChatSession(key, file, name, messages);
            chat.error = 'Could not expand the greeting. Open the current interface to continue.';
            return chat;
        }
    }
    writer.markChatReady();
    const session = new ChatSession(key, file, name, messages, metadata, async () => {
        if (!metadata.integrity && crypto.randomUUID) metadata.integrity = crypto.randomUUID();
        const response = await writer.saveChatFile(
            destination,
            { ...header, chat_metadata: metadata },
            messages,
            false,
        );
        if (!response?.ok) throw new Error('Keep this tab open and retry.');
    });
    if (visibleGreeting) session.visible[0] = visibleGreeting;
    return session;
}

export class ChatSession {
    controller = $state.raw<AbortController>();
    pending = $state.raw<Promise<void>>();
    saveError = $state('');
    error = $state('');
    draft = $state('');
    visible: ChatRows;

    constructor(
        readonly key: string,
        readonly file: string,
        readonly name: string,
        readonly messages: ChatRows,
        readonly metadata?: Record<string, unknown>,
        private readonly write?: () => Promise<void>,
    ) {
        this.visible = $state([...messages]);
    }

    private track(task: (write: () => Promise<void>) => Promise<void>) {
        if (this.pending || !this.write) return;
        unsaved.set(this.key, this);
        this.saveError = '';
        this.pending = task(this.write)
            .then(() => {
                unsaved.delete(this.key);
            })
            .catch((error: unknown) => {
                this.saveError = 'Could not save ' + this.file + '. ' + (error instanceof Error ? error.message : '');
                toast.error(this.saveError);
            })
            .finally(() => {
                this.pending = undefined;
            });
    }

    retrySave() {
        this.track((write) => write());
    }

    send(prepared: PreparedChat, text: string) {
        this.track(async (write) => {
            const controller = new AbortController();
            this.controller = controller;
            this.error = '';
            const count = this.messages.length;
            let userSaved = false;
            try {
                await prepared.send(
                    text,
                    controller.signal,
                    (messages: ChatRows) => {
                        // The engine streams into the same row. Only the newest turn needs a fresh identity.
                        const last = messages.length - 1;
                        this.visible[last] = { ...messages[last] };
                    },
                    async () => {
                        await write();
                        userSaved = true;
                    },
                );
            } catch (error) {
                if (!userSaved && this.messages.length > count) {
                    this.error = 'Your message did not reach the provider.';
                    throw error;
                }
                if (!controller.signal.aborted) {
                    this.error = 'Could not generate a reply. ' + (error instanceof Error ? error.message : '');
                }
            } finally {
                this.controller = undefined;
            }
            // The user message was saved before sending. Stop also commits any partial response.
            if (this.messages.length === count && !this.draft) this.draft = text;
            if (this.messages.length > count + 1) await write();
        });
    }
}
