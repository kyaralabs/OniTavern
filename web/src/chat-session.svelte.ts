import { getMessageDeletionStartId } from '#shared/slash-commands/messages.js';
import { createChatWriter } from '#shared/chat-save.js';
import { untrack } from 'svelte';
import { SvelteMap, SvelteSet } from 'svelte/reactivity';
import { toast } from 'svelte-sonner';
import { chatRow } from '../../shared/contracts/responses.ts';
import { restoreBackground } from './backgrounds.ts';
import { messageAttachments } from './attachments.ts';
import { cardNames, getCharacter } from './characters.ts';
import { getGroup } from './groups.ts';
import { postChat, readChat } from './api.ts';
import { saveCopy } from './chat-copies.ts';
import { rememberChat, searchChats } from './chat-files.ts';
import { chatLink, newIntegrity, ownerName, type ChatRows, type Target } from './chat.ts';
import type { PreparedChat } from './generation.ts';
import type { GenerationType } from './solo-prompt.ts';
import { selectSwipe, swipeIndex, syncSwipe } from './swipes.ts';
import { latestSummary, setSummary, summaryDue, summaryEnabled, summarySettings } from './summary.ts';
import type { Connection } from './connection.svelte.ts';
import type { ChoosePersona } from './personas.ts';
import { fields, string, type Fields } from './fields.ts';
import { openEvents, type QuickTask } from './quick-events.ts';
import type { attachCommands, CommandShell, CommandView } from './command-host.ts';
import type { SlashCommandClosure } from '#shared/slash-commands/SlashCommandClosure.js';
import type { prepareCommands } from './commands.ts';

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

export async function loadChat(
    target: Target,
    signal: AbortSignal,
    connection: Connection,
    choose: ChoosePersona,
    replacing?: ChatSession,
) {
    const { file, group, avatar = '' } = target;
    const key = chatKey(target);
    // Starting or finishing a save must not cause the active page to reload.
    const current = untrack(() => unsaved.get(key));
    if (current && current !== replacing) return current;
    if (avatar === '' && !group && file === 'Temporary chat') {
        return new ChatSession(
            key,
            file,
            'Assistant',
            [
                {
                    name: 'SillyTavern System',
                    is_system: true,
                    is_user: false,
                    mes: 'This chat is temporary. Its messages disappear when you leave.',
                    extra: { type: 'assistant_note', isSmallSys: true },
                },
            ],
            {},
            async () => {},
        );
    }

    const writer = createChatWriter({
        getHeaders: () => ({}),
        readChat,
        post: (path, body, options) => postChat(path, body, { ...options, signal: options.signal ?? signal }),
        onConflict: () => {
            throw new Error('This chat changed elsewhere. Copy your unsaved messages before reloading.');
        },
    });
    const destination = group ? { id: file } : { avatar_url: avatar, file_name: file };
    const { header, fresh, messages } = await writer.loadChatFile(destination);
    signal.throwIfAborted();
    if (fresh) throw new Error('Chat unavailable');
    const parsed = chatRow.safeParse(
        group && !header ? { user_name: 'unused', character_name: 'unused', chat_metadata: {} } : header,
    ).data;
    const character = parsed?.character_name;
    const name = character && character !== 'unused' ? character : ownerName(avatar, group);
    // Older character chats can have a named header with no metadata. Their first save
    // preserves that header and adds an integrity token, like the original page.
    const metadata = parsed?.chat_metadata ?? (parsed?.user_name && character && !group ? {} : undefined);
    if (
        (!avatar && !group) ||
        !metadata ||
        (!group && !messages.length && !metadata.integrity) ||
        (metadata.integrity != null && typeof metadata.integrity !== 'string')
    ) {
        return new ChatSession(key, file, name, messages);
    }

    restoreBackground(metadata);
    let groupName: string | undefined;
    if (group) {
        const record = await getGroup(group, signal).catch(() => undefined);
        signal.throwIfAborted();
        if (!record?.chats?.some((id) => String(id) === file)) return new ChatSession(key, file, name, messages);
        groupName = record.name ?? undefined;
        if (String(record.chat_id) !== file) {
            const { rememberGroupChat } = await import('./group-files.ts');
            signal.throwIfAborted();
            await rememberGroupChat(record, file);
            signal.throwIfAborted();
        }
    }
    const { resolvePersona } = await import('./personas.ts');
    let persona;
    try {
        persona = await resolvePersona(connection, target, string(metadata.persona), choose, signal);
    } catch {
        signal.throwIfAborted();
        // Keep the loaded history readable without allowing a send under the wrong identity.
        const chat = new ChatSession(key, file, name, messages);
        chat.needsPersona = true;
        return chat;
    }
    signal.throwIfAborted();

    // The current interface selects a preset with the exact card or group name
    // on chat change. Do not rely on an old chat header after a card rename.
    const files = connection.library.openai;
    if (files.size && !(files.size === 1 && files.has(connection.presetName))) {
        const candidate = group
            ? groupName
            : (cardNames.get(avatar) ?? (await getCharacter(avatar, signal).catch(() => undefined))?.name);
        signal.throwIfAborted();
        const preset = candidate && files.get(candidate);
        if (candidate && preset && candidate !== connection.presetName && connection.settings) {
            try {
                const { applyPreset } = await import('./writing-presets.ts');
                signal.throwIfAborted();
                const change = applyPreset(connection.settings, 'openai', candidate, preset, connection.bindPreset);
                if (await connection.saveConfiguration(change, replacing ? connection.settings : undefined))
                    toast.info('Writing preset applied: ' + candidate);
                else toast.warning('Could not apply “' + candidate + '”. Check your settings in AI.');
            } catch {
                signal.throwIfAborted();
                toast.warning('Could not read the writing preset “' + candidate + '”.');
            }
            signal.throwIfAborted();
        }
    }

    // Greeting alternatives retain their original macros. Expand the selected one
    // on every visit, even when the user has not configured a provider yet.
    async function greeting(row: ChatRows[number], operation?: AbortSignal, previousName?: string) {
        const first = chatRow.safeParse(row).data;
        const display = first?.extra?.display_text;
        const override = typeof display === 'string' && display;
        const source = override || first?.mes;
        if (
            !first ||
            first.is_user ||
            first.is_system ||
            !source ||
            (previousName === undefined && !/<|\{\{/.test(source))
        )
            return row;
        const { expandGreeting } = await import('./new-chat.ts');
        await connection.loading;
        if (!connection.settings) throw new Error('Could not load settings.');
        const text = await expandGreeting(
            avatar,
            connection.settings,
            metadata!,
            messages[0] === row ? messages : [row],
            source,
            file,
            operation,
            override ? undefined : previousName,
        );
        // Set both fields on the display copy. An override can expand to empty, when
        // the renderer falls back to mes. Keep the original for prompts and saves.
        if (override) return { ...first, mes: text, extra: { ...first.extra, display_text: text } };
        row.mes = text;
        return row;
    }
    const refresh = !group && persona?.previousName !== undefined && canRefreshGreeting(messages, metadata);
    let visibleGreeting: ChatRows[number] | undefined;
    try {
        if (!group && messages.length && !refresh) visibleGreeting = await greeting(messages[0], signal);
    } catch {
        signal.throwIfAborted();
        const chat = new ChatSession(key, file, name, messages);
        chat.error = 'Could not expand the greeting. Open the current interface to continue.';
        return chat;
    }
    writer.markChatReady();
    // Copies of old chats without metadata must inherit the same bindings as the writer.
    const activeHeader = { ...parsed, chat_metadata: metadata };
    const session = new ChatSession(
        key,
        file,
        name,
        messages,
        metadata,
        async () => {
            // Message edits mark the greeting as changed. That alone doesn't justify
            // inserting a header into an old group file. An empty chat needs a row to reopen.
            const keepHeaderless =
                !header && messages.length > 0 && Object.keys(metadata).every((key) => key === 'tainted');
            if (!keepHeaderless && !metadata.integrity) metadata.integrity = newIntegrity();
            const response = await writer.saveChatFile(
                destination,
                keepHeaderless ? null : activeHeader,
                messages,
                false,
            );
            if (!response?.ok) throw new Error('Keep this tab open and retry.');
        },
        group ? undefined : greeting,
        activeHeader,
        group,
    );
    if (visibleGreeting) session.visible[0] = visibleGreeting;
    if (persona) await session.updatePersona(persona.lock, persona.previousName, signal);
    return session;
}

function canRefreshGreeting(messages: ChatRows, metadata: Record<string, unknown>) {
    if (messages.length !== 1 || metadata.tainted) return false;
    const [row] = messages;
    if (row.is_user || row.is_system || row.gen_started || unsupported(row)) return false;
    const { rawFiles, rawMedia } = messageAttachments(row.extra);
    return !rawFiles.length && !rawMedia.length;
}

function unsupported(row: ChatRows[number]) {
    const extra = row.extra as Record<string, unknown> | undefined;
    return (
        typeof row.mes !== 'string' ||
        !!extra?.video ||
        !!extra?.audio ||
        (Array.isArray(extra?.media) && messageAttachments(extra).media.some((item) => item.type !== 'image'))
    );
}

export class ChatSession {
    unsupportedMessages: boolean;
    needsPersona = false;
    controller = $state.raw<AbortController>();
    backgroundSummary = $state.raw<AbortController>();
    summarizing = $state(false);
    private summaryPending = false;
    script = $state.raw<ReturnType<typeof prepareCommands>['controller']>();
    private retryCommandSave?: () => Promise<void>;
    globalConflict = $state(false);
    pending = $state.raw<Promise<void>>();
    saveError = $state('');
    error = $state('');
    draft = $state('');
    files = $state.raw<File[]>([]);
    checkingFiles = $state(false);
    hasDraft = $derived(
        !!this.draft || !!this.files.length || this.checkingFiles || !!this.pending || !!this.saveError,
    );
    writingDraft = $state(false);
    speaker = $state('');
    // The composer and /trigger prepare separate turns. Keep only the speaker's
    // avatar for each live row so rendering can use the current card and settings.
    readonly displaySpeakers = new WeakMap<ChatRows[number], string>();
    visible: ChatRows;

    constructor(
        readonly key: string,
        readonly file: string,
        readonly name: string,
        readonly messages: ChatRows,
        readonly metadata?: Record<string, unknown>,
        private readonly write?: () => Promise<void>,
        private readonly greeting?: (
            row: ChatRows[number],
            signal?: AbortSignal,
            previousName?: string,
        ) => Promise<ChatRows[number]>,
        private readonly header?: ChatRows[number],
        readonly group?: string,
    ) {
        this.visible = $state([...messages]);
        this.unsupportedMessages = $state(messages.some(unsupported));
    }

    private track(task: (write: () => Promise<void>) => Promise<void>, owner: () => ChatSession = () => this) {
        if (this.pending || !this.write) return;
        const length = this.messages.length;
        const last = this.messages.at(-1)?.mes;
        unsaved.set(this.key, this);
        this.saveError = '';
        this.pending = task(this.write)
            .then(() => {
                unsaved.delete(owner().key);
            })
            .catch((error: unknown) => {
                const session = owner();
                session.saveError =
                    'Could not save ' + session.file + '. ' + (error instanceof Error ? error.message : '');
                toast.error(session.saveError, { position: 'top-center' });
            })
            .finally(() => {
                owner().pending = undefined;
                // Check once per complete turn. A retry already sees the new tail,
                // so remember the change until the writer has acknowledged it.
                const tail = this.messages.at(-1);
                if (owner() !== this || this.summarizing || this.error || !tail) return;
                this.summaryPending ||=
                    this.messages.length === length
                        ? tail.mes !== last
                        : this.messages.length < length || (!tail.is_user && !tail.is_system);
                if (!this.summaryPending || this.saveError) return;
                this.summaryPending = false;
                if (!this.view || this.backgroundSummary || this.unsupportedMessages) return;
                const { connection } = this.view;
                const saved = connection.settings;
                if (
                    saved &&
                    summaryEnabled(saved) &&
                    connection.active &&
                    !connection.dirty &&
                    !connection.modelProblem &&
                    summaryDue(this.messages, summarySettings(saved))
                )
                    void this.summarize(true).catch((error: unknown) => {
                        if (error instanceof Error && error.name !== 'AbortError' && !this.saveError)
                            toast.error(error.message);
                    });
            });
    }

    currentSummary() {
        const active = latestSummary(this.messages);
        // On reload the original prompt reader skips the last message, even
        // in a chat with just a greeting. Keep its saved text editable.
        if (active.index < 0 && this.messages.length === 1) {
            const value = string(fields(this.messages[0].extra).memory);
            if (value) return { index: 0, value, inactive: true };
        }
        return { ...active, inactive: false };
    }

    async saveSummary(
        value: string | null,
        index = value === null ? this.currentSummary().index : Math.max(0, this.messages.length - 2),
    ) {
        if (!this.write || this.pending || !this.messages[index]) return false;
        this.track((write) => {
            setSummary(this.messages, index, value);
            return write();
        });
        await this.pending;
        return !this.saveError;
    }

    async summarize(automatic = false) {
        if (!this.view || this.pending || this.backgroundSummary || this.summarizing)
            throw new Error('Wait for the current request to finish.');
        this.summarizing = true;
        try {
            this.runCommand(this.view.connection, this.view.shell, { automatic });
            await this.pending;
            if (this.saveError || this.error) throw new Error(this.saveError || this.error);
        } finally {
            this.summarizing = false;
        }
    }

    retrySave() {
        this.track((write) => (this.retryCommandSave ? this.retryCommandSave() : write()));
    }

    keepNewerGlobals() {
        if (!this.globalConflict || this.pending) return;
        this.retryCommandSave = undefined;
        this.globalConflict = false;
        this.saveError = '';
        unsaved.delete(this.key);
    }

    get world() {
        return string(this.metadata?.world_info);
    }

    setWorld(name: string) {
        if (!this.saveError && this.world !== name) void this.saveMetadata({ world_info: name || undefined });
    }

    async saveMetadata(changes: Fields) {
        const metadata = this.metadata;
        if (!metadata || this.pending) return false;
        this.track((write) => {
            for (const [key, value] of Object.entries(changes)) {
                if (value === undefined) delete metadata[key];
                else metadata[key] = value;
            }
            return write();
        });
        await this.pending;
        return !this.saveError;
    }

    async refreshGreeting(previousName: string, signal = this.controller?.signal) {
        if (this.group || !this.metadata || !this.greeting || !canRefreshGreeting(this.messages, this.metadata))
            return false;
        this.visible[0] = await this.greeting(this.messages[0], signal, previousName);
        return true;
    }

    async updatePersona(lock: string, previousName?: string, signal?: AbortSignal) {
        if (!this.metadata || this.pending || this.saveError) return;
        const refresh = !this.group && previousName !== undefined && canRefreshGreeting(this.messages, this.metadata);
        const changed = lock !== string(this.metadata.persona);
        if (!refresh && !changed) return;
        this.track(async (write) => {
            if (lock) this.metadata!.persona = lock;
            else delete this.metadata!.persona;
            if (refresh && this.greeting) {
                try {
                    await this.refreshGreeting(previousName!, signal);
                } catch {
                    this.error = 'Persona switched, but the greeting could not be updated.';
                    if (!changed) return;
                }
            }
            await write();
        });
        await this.pending;
    }

    syncPersona(avatar: string, name: string) {
        this.track(async (write) => {
            for (const [i, row] of this.messages.entries()) {
                if (!row.is_user) continue;
                const updated = {
                    ...row,
                    name,
                    force_avatar: '/thumbnail?type=persona&file=' + encodeURIComponent(avatar),
                };
                this.messages[i] = this.visible[i] = updated;
            }
            await write();
        });
        return this.pending;
    }

    toggleHidden(index: number) {
        this.track(async (write) => {
            const row = this.messages[index];
            const is_system = !row.is_system;
            this.messages[index] = { ...row, is_system };
            this.visible[index].is_system = is_system;
            await write();
        });
    }

    deletionStart(index: number) {
        return getMessageDeletionStartId(this.messages, index);
    }

    deleteMessage(index: number) {
        this.track(async (write) => {
            const start = this.deletionStart(index);
            this.messages.splice(start, index - start + 1);
            this.visible.splice(start, index - start + 1);
            this.metadata!.tainted = true;
            this.unsupportedMessages = this.messages.some(unsupported);
            await write();
        });
    }

    saveEdit(
        index: number,
        edited: ChatRows[number] & { extra: Record<string, unknown> },
        metadata: Record<string, unknown>,
    ) {
        this.track(async (write) => {
            Object.assign(this.metadata!, metadata);
            const row = Array.isArray(edited.swipes)
                ? syncSwipe(edited, edited.mes === this.messages[index].mes)
                : edited;
            // A reasoning-only edit must leave an expanded greeting visible.
            if (!index && edited.extra.display_text) {
                this.visible[index].extra = {
                    ...edited.extra,
                    display_text: chatRow.parse(this.visible[index]).extra?.display_text,
                };
            } else {
                this.visible[index] = row;
            }
            this.messages[index] = row;
            this.unsupportedMessages = this.messages.some(unsupported);
            await write();
        });
    }

    async copyChat(avatar: string, index: number, checkpoint?: string) {
        const header = this.header;
        if (!header) throw new Error('Save a chat before making a copy.');
        const branch = checkpoint === undefined;
        const row = this.messages[index];
        const file = await saveCopy(
            avatar,
            { header, messages: this.messages.slice(0, index + 1) },
            branch ? 'Branch' : 'Checkpoint',
            this.file,
            checkpoint,
            this.group,
        );
        // The row and its active swipe can have distinct timestamps and extra fields.
        const linked = (item: ChatRows[number]) => {
            const extra = item.extra as Record<string, unknown> | undefined;
            return branch
                ? { ...extra, branches: [...(Array.isArray(extra?.branches) ? extra.branches : []), file] }
                : { ...extra, bookmark_link: file };
        };
        const updated: ChatRows[number] = { ...row, extra: linked(row) };
        const id = swipeIndex(row);
        if (Array.isArray(row.swipe_info) && row.swipe_info[id]) {
            const info: ChatRows = [...row.swipe_info];
            info[id] = { ...info[id], extra: linked(info[id]) };
            updated.swipe_info = info;
        }
        this.messages[index] = updated;
        this.visible[index].extra = linked(this.visible[index]);

        return file;
    }

    async fork(avatar: string, index: number, checkpoint?: string) {
        const header = this.header;
        if (!header || this.pending || this.saveError) return;
        const branch = checkpoint === undefined;
        const from = location.href;
        let failure = '';
        let file = '';
        this.error = '';
        this.track(async (write) => {
            try {
                file = await this.copyChat(avatar, index, checkpoint);
            } catch (error) {
                // A failed copy has not dirtied the parent. Don't offer to retry its save.
                failure = error instanceof Error ? error.message : 'Could not copy this chat.';
                return;
            }
            await write();
        });
        await this.pending;
        if (failure) return failure;
        if (this.saveError) this.saveError += ' The copy was created. Retry to save its link.';
        else if (branch && from === location.href) await this.openLinked(avatar, file, true);
        else toast.success('Created ' + file);
    }

    async openLinked(avatar: string, file: string, created = false) {
        const from = location.href;
        if (!created) {
            try {
                if (!(await searchChats(avatar, '', undefined, this.group)).some((item) => item.file === file)) {
                    toast.warning('Linked chat unavailable. It may have been renamed or deleted.');
                    return;
                }
            } catch {
                toast.error('Could not load the chat list.');
                return;
            }
        }
        if (from !== location.href || this.pending || this.saveError) return;
        if (this.draft || this.files.length) {
            toast.info((created ? 'Branch saved. ' : '') + 'Send or clear the draft before switching chats.');
            return;
        }
        location.hash = chatLink({ avatar, file, group: this.group });
        if (created && !this.group) await rememberChat(avatar, file);
    }

    async showSwipe(id: number) {
        const index = this.messages.length - 1;
        const pristine = index === 0 && !this.metadata?.tainted;
        const row = selectSwipe(this.messages[index], id, pristine);
        this.visible[index] = pristine && this.greeting ? await this.greeting(row, this.controller?.signal) : row;
        this.messages[index] = row;
        this.unsupportedMessages = this.messages.some(unsupported);
    }

    switchSwipe(id: number) {
        this.track(async (write) => {
            this.error = '';
            try {
                await this.showSwipe(id);
            } catch {
                this.error = 'Could not open this swipe.';
                return;
            }
            await write();
        });
    }

    readonly ephemeral = new SvelteSet<string>();

    clearEphemeral() {
        if (!this.ephemeral.size) return false;
        const injections = fields(this.metadata?.script_injects);
        for (const id of this.ephemeral) delete injections[id];
        this.ephemeral.clear();
        return true;
    }

    view?: CommandView;
    mounted?: () => void;

    runCommand(
        connection: Connection,
        shell: CommandShell,
        callback?: SlashCommandClosure | QuickTask | { automatic: boolean } | { backgrounds: string[] },
    ) {
        const initial = this.view?.target;
        const settings = connection.settings;
        if (!initial || !this.metadata || !settings || connection.stale || connection.pending || this.saveError) return;
        const text = callback && 'rawText' in callback ? callback.rawText : this.draft;
        const autoStack: boolean[] = [];
        let active: ChatSession = this;
        this.track(
            async () => {
                this.error = '';
                const controller = new AbortController();
                this.controller = controller;
                const { signal } = controller;
                let length = this.messages.length;
                let saveFailure: unknown;
                let run: ReturnType<typeof prepareCommands> | undefined;
                let commands: ReturnType<typeof attachCommands>;
                let close = false;
                const dirty = () => !!run?.writes?.local || active.messages.length !== length;
                let afterRetry: (() => Promise<void>) | undefined;
                const saveChat = async (afterSave?: () => Promise<void>) => {
                    try {
                        await active.write!();
                        length = active.messages.length;
                        if (run?.writes) run.writes.local = false;
                    } catch (error) {
                        saveFailure = error;
                        afterRetry = afterSave;
                        controller.abort();
                        throw error;
                    }
                    await afterSave?.();
                };
                try {
                    const [{ prepareCommands, loadCommandChat }, { attachCommands }] = await Promise.all([
                        import('./commands.ts'),
                        import('./command-host.ts'),
                    ]);
                    const flush = async () => {
                        await commands.finish();
                        if (dirty()) await saveChat();
                        signal.throwIfAborted();
                    };
                    const bind = async (target: Target, chat: ChatSession) => {
                        const saved = connection.settings;
                        if (!saved || !chat.metadata) throw new Error('Reload settings before running this command.');
                        const solo = await loadCommandChat(target, saved, chat.metadata, connection.models, signal);
                        signal.throwIfAborted();
                        length = chat.messages.length;
                        if (chat !== active) {
                            // Hand off the one pending writer before the old component unmounts.
                            const previous = active;
                            chat.pending = previous.pending;
                            chat.controller = controller;
                            chat.script = previous.script;
                            chat.draft = previous.draft;
                            chat.files = previous.files;
                            previous.pending = previous.controller = previous.script = undefined;
                            unsaved.delete(previous.key);
                            active = chat;
                            unsaved.set(chat.key, chat);
                            // Chat.svelte is lazy loaded. Wait for its actual mount, including the message list.
                            await new Promise<void>((resolve) => {
                                function mounted() {
                                    signal.removeEventListener('abort', mounted);
                                    chat.mounted = undefined;
                                    resolve();
                                }
                                chat.mounted = mounted;
                                signal.addEventListener('abort', mounted, { once: true });
                                shell.show(target);
                            });
                            signal.throwIfAborted();
                        } else if (!callback && chat.draft === text) chat.draft = '';
                        const view = chat.view;
                        if (!view) throw new Error('Reopen the chat to run this command.');
                        const next = prepareCommands(
                            solo,
                            chat.messages,
                            chat.file,
                            view.output,
                            view.displayed,
                            () => chat.draft,
                            run?.controller,
                            run,
                        );
                        commands = attachCommands(next, solo, chat, connection, shell, {
                            autoStack,
                            current: () => active,
                            settings: saved,
                            signal,
                            view,
                            saveChat,
                            flush,
                            async switchChat(destination) {
                                await flush();
                                close = !destination;
                                const to = destination ?? { avatar: '', file: 'Temporary chat' };
                                const session = await loadChat(to, signal, connection, shell.choosePersona, active);
                                signal.throwIfAborted();
                                if (session.pending || session.saveError)
                                    throw new Error('Finish saving that chat before switching to it.');
                                if (!session.write || !session.metadata || session.unsupportedMessages) {
                                    // Navigation works for read-only chats, but the rest of the script cannot run there.
                                    controller.abort();
                                    shell.show(to);
                                    return;
                                }
                                await bind(to, session);
                                await commands.start({ events: openEvents(session) });
                            },
                        });
                        if (run) {
                            // A closure was parsed once, including commands nested inside loops. Keep
                            // its scopes and pipe, but bind every callback to the new destination.
                            for (const [name, command] of Object.entries(run.parser.commands))
                                command.callback = next.parser.commands[name].callback;
                            next.parser.commands = run.parser.commands;
                        }
                        run = next;
                        chat.script = run.controller;
                    };
                    await bind(initial, this);
                    const script = run!.controller;
                    signal.addEventListener('abort', () => script.abort('Stopped', true), { once: true });
                    try {
                        if (callback && 'automatic' in callback) await commands!.summarize(callback.automatic);
                        else if (callback && 'backgrounds' in callback)
                            await commands!.chooseBackground(callback.backgrounds);
                        else if (callback && !('rawText' in callback)) await commands!.start(callback);
                        else {
                            const closure = run!.parse(text);
                            if (callback) closure.scope.parent = callback.scope.parent;
                            const result = await closure.execute();
                            if (result.isAborted && !result.isQuietlyAborted)
                                toast.warning(result.abortReason || 'Command stopped.');
                        }
                    } finally {
                        await commands!.finish();
                    }
                    run!.checkMacros();
                } catch (error) {
                    if (!signal.aborted && !saveFailure) {
                        active.error = error instanceof Error ? error.message : 'Could not run command.';
                        if (!callback && active === this && !this.draft) this.draft = text;
                    }
                } finally {
                    active.script = undefined;
                    active.controller = undefined;
                }
                // Keep completed commands, including those before /abort or an execution error.
                // Retrying a failed save must never execute the script a second time.
                active.unsupportedMessages = active.messages.some(unsupported);
                let changed = !!saveFailure || dirty();
                const write = active.write!;
                const global = run?.writes?.global ? run.globals : undefined;
                if (global || afterRetry) {
                    const original = fields(fields(settings.extension_settings).variables).global;
                    active.retryCommandSave = async () => {
                        if (changed) {
                            await write();
                            changed = false;
                            await afterRetry?.();
                        }
                        if (!global) {
                            active.retryCommandSave = undefined;
                            return;
                        }
                        // Preserve unrelated preferences saved while the script or retry was waiting.
                        const current = connection.settings;
                        const extensions = fields(current?.extension_settings);
                        const variables = fields(extensions.variables);
                        if (!current || connection.stale) throw new Error('Reload settings in AI before retrying.');
                        if (JSON.stringify(variables.global) !== JSON.stringify(original)) {
                            active.globalConflict = true;
                            throw new Error(
                                'Global variables changed elsewhere. Keep the newer values to discard this script’s global changes.',
                            );
                        }
                        const next = {
                            ...current,
                            extension_settings: { ...extensions, variables: { ...variables, global } },
                        };
                        if (!(await connection.savePreferences(current, next)))
                            throw new Error(
                                'Global variables could not be saved. Check your settings before retrying.',
                            );
                        active.retryCommandSave = undefined;
                    };
                }
                if (saveFailure) throw saveFailure;
                if (active.retryCommandSave) await active.retryCommandSave();
                else if (changed) await write();
                if (close && !signal.aborted) shell.show(undefined);
            },
            () => active,
        );
    }

    refreshReply() {
        const last = this.messages.length - 1;
        if (this.visible.length > this.messages.length) this.visible.length = this.messages.length;
        this.visible[last] = this.messages[last];
    }

    generate(prepared: PreparedChat, type: GenerationType, forced?: string) {
        this.track(async (write) => {
            const controller = new AbortController();
            this.controller = controller;
            this.error = '';
            this.writingDraft = type === 'impersonate';
            const draft = this.draft;
            let saving: 'user' | 'reply' | undefined;
            let updated = false;
            try {
                await prepared.generate(
                    type,
                    draft,
                    type === 'normal' || (type === 'continue' && draft) ? this.files : [],
                    controller.signal,
                    async (kind) => {
                        if (kind === 'user') {
                            if (type === 'normal' || type === 'continue') {
                                if (this.draft === draft) this.draft = '';
                                this.files = [];
                            }
                            this.refreshReply();
                        }
                        saving = kind;
                        await write();
                        saving = undefined;
                        updated = false;
                    },
                    (suggestion) => {
                        updated = true;
                        if (suggestion !== undefined) this.draft = suggestion;
                        else this.refreshReply();
                    },
                    forced,
                );
            } catch (error) {
                if (saving) {
                    if (saving === 'user') this.error = 'Your message did not reach the provider.';
                    throw error;
                }
                if (!controller.signal.aborted) {
                    this.error = 'Could not generate a reply. ' + (error instanceof Error ? error.message : '');
                }
            } finally {
                this.controller = undefined;
                this.speaker = '';
                this.writingDraft = false;
            }
            // Stop also commits visible output that replaced a row without changing the chat length.
            if (this.clearEphemeral() || updated) await write();
        });
    }
}
