import { createChatWriter } from '#shared/chat-save.js';
import { untrack } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';
import { toast } from 'svelte-sonner';
import { chatRow } from '../../shared/contracts/responses.ts';
import { api, postChat, readChat } from './api.ts';
import { ownerName, type ChatRows, type Target } from './chat.ts';
import type { PreparedChat } from './generation.ts';

// Keep only in-flight or failed saves. Reopening one must never start another writer from an older revision.
const unsaved = new SvelteMap<string, ChatSession>();

export function hasUnsavedChats() {
    return unsaved.size > 0;
}

export async function finishChats() {
    for (const chat of unsaved.values()) chat.controller?.abort();
    await Promise.all([...unsaved.values()].map((chat) => chat.pending));
    return !hasUnsavedChats();
}

export async function loadChat(target: Target, signal: AbortSignal) {
    const { file, group, avatar = '' } = target;
    const key = JSON.stringify([file, group, avatar]);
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
        !messages.length ||
        (metadata.integrity != null && typeof metadata.integrity !== 'string')
    ) {
        return new ChatSession(key, file, name, messages);
    }

    writer.markChatReady();
    return new ChatSession(key, file, name, messages, metadata, async () => {
        if (!metadata.integrity && crypto.randomUUID) metadata.integrity = crypto.randomUUID();
        const response = await writer.saveChatFile(
            destination,
            { ...header, chat_metadata: metadata },
            messages,
            false,
        );
        if (!response?.ok) throw new Error('Keep this tab open and retry.');
    });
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
                this.visible = [...this.messages];
            }
            // The user message was saved before sending. Stop also commits any partial response.
            if (this.messages.length === count && !this.draft) this.draft = text;
            if (this.messages.length > count + 1) await write();
        });
    }
}
