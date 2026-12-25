import { createChatWriter } from '#shared/chat-save.js';
import { untrack } from 'svelte';
import { SvelteMap, SvelteSet } from 'svelte/reactivity';
import { toast } from 'svelte-sonner';
import { chatRow } from '../../shared/contracts/responses.ts';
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
import type { Connection } from './connection.svelte.ts';
import type { ChoosePersona } from './personas.ts';
import { fields, string, type Fields } from './fields.ts';
import type { CommandHost } from './command-host.ts';
import type { CommandOutput, prepareCommands } from './commands.ts';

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

export async function loadChat(target: Target, signal: AbortSignal, connection: Connection, choose: ChoosePersona) {
    const { file, group, avatar = '' } = target;
    const key = chatKey(target);
    // Starting or finishing a save must not cause the active page to reload.
    const current = untrack(() => unsaved.get(key));
    if (current) return current;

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
                if (await connection.saveConfiguration(change)) toast.info('Writing preset applied: ' + candidate);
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
    async function greeting(row: ChatRows[number], previousName?: string) {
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
            signal,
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
        if (!group && messages.length && !refresh) visibleGreeting = await greeting(messages[0]);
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
    if (persona) await session.updatePersona(persona.lock, persona.previousName);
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
        (Array.isArray(extra?.media) && messageAttachments(extra).media.some((item) => item.type !== 'image')) ||
        !!extra?.memory ||
        [extra?.tool_invocations, extra?.swipe_tool_calls].some((value) => Array.isArray(value) && value.length > 0)
    );
}

export class ChatSession {
    unsupportedMessages: boolean;
    needsPersona = false;
    controller = $state.raw<AbortController>();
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
    visible: ChatRows;

    constructor(
        readonly key: string,
        readonly file: string,
        readonly name: string,
        readonly messages: ChatRows,
        readonly metadata?: Record<string, unknown>,
        private readonly write?: () => Promise<void>,
        private readonly greeting?: (row: ChatRows[number], previousName?: string) => Promise<ChatRows[number]>,
        private readonly header?: ChatRows[number],
        readonly group?: string,
    ) {
        this.visible = $state([...messages]);
        this.unsupportedMessages = $state(messages.some(unsupported));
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
                toast.error(this.saveError, { position: 'top-center' });
            })
            .finally(() => {
                this.pending = undefined;
            });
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

    async updatePersona(lock: string, previousName?: string) {
        if (!this.metadata || this.pending || this.saveError) return;
        const refresh = !this.group && previousName !== undefined && canRefreshGreeting(this.messages, this.metadata);
        const changed = lock !== string(this.metadata.persona);
        if (!refresh && !changed) return;
        this.track(async (write) => {
            if (lock) this.metadata!.persona = lock;
            else delete this.metadata!.persona;
            if (refresh && this.greeting) {
                try {
                    this.visible[0] = await this.greeting(this.messages[0], previousName);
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

    deleteMessage(index: number) {
        this.track(async (write) => {
            this.messages.splice(index, 1);
            this.visible.splice(index, 1);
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

    async fork(avatar: string, index: number, checkpoint?: string) {
        const header = this.header;
        if (!header || this.pending || this.saveError) return;
        const branch = checkpoint === undefined;
        const from = location.href;
        let failure = '';
        let file = '';
        this.error = '';
        this.track(async (write) => {
            const row = this.messages[index];
            try {
                file = await saveCopy(
                    avatar,
                    { header, messages: this.messages.slice(0, index + 1) },
                    branch ? 'Branch' : 'Checkpoint',
                    this.file,
                    checkpoint,
                    this.group,
                );
            } catch (error) {
                // A failed copy has not dirtied the parent. Don't offer to retry its save.
                failure = error instanceof Error ? error.message : 'Could not copy this chat.';
                return;
            }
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
        this.visible[index] = pristine && this.greeting ? await this.greeting(row) : row;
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

    runCommand(
        target: Target,
        connection: Connection,
        output: CommandOutput,
        displayed: () => string | undefined,
        reasoningVisibility: CommandHost['reasoningVisibility'],
    ) {
        const settings = connection.settings;
        const metadata = this.metadata;
        if (!metadata || !settings || connection.stale || connection.pending || this.saveError) return;
        const text = this.draft;
        this.track(async (write) => {
            this.error = '';
            const controller = new AbortController();
            this.controller = controller;
            const { signal } = controller;
            let length = this.messages.length;
            let saveFailure: unknown;
            const saveChat = async () => {
                try {
                    await write();
                    length = this.messages.length;
                    if (run?.writes) run.writes.local = false;
                } catch (error) {
                    saveFailure = error;
                    controller.abort();
                    throw error;
                }
            };
            let run: ReturnType<typeof prepareCommands> | undefined;
            try {
                const [{ prepareCommands, loadCommandChat }, { attachCommands }] = await Promise.all([
                    import('./commands.ts'),
                    import('./command-host.ts'),
                ]);
                const solo = await loadCommandChat(target, settings, metadata, connection.models, signal);
                signal.throwIfAborted();
                if (this.draft === text) this.draft = '';
                run = prepareCommands(solo, this.messages, this.file, output, displayed, () => this.draft);
                const finish = attachCommands(
                    run,
                    solo,
                    this,
                    connection,
                    settings,
                    signal,
                    output,
                    reasoningVisibility,
                    saveChat,
                );
                const script = run.controller;
                this.script = script;
                signal.addEventListener('abort', () => script.abort('Stopped', true), { once: true });
                const result = await run.execute(text).finally(finish);
                if (result.isAborted && !result.isQuietlyAborted)
                    toast.warning(result.abortReason || 'Command stopped.');
            } catch (error) {
                if (!signal.aborted && !saveFailure) {
                    this.error = error instanceof Error ? error.message : 'Could not run command.';
                    if (!this.draft) this.draft = text;
                }
            } finally {
                this.script = undefined;
                this.controller = undefined;
            }
            // Keep completed commands, including those before /abort or an execution error.
            // Retrying a failed save must never execute the script a second time.
            this.unsupportedMessages = this.messages.some(unsupported);
            let changed = !!saveFailure || run?.writes?.local || this.messages.length !== length;
            if (run?.writes?.global) {
                const global = run.globals;
                const original = fields(fields(settings.extension_settings).variables).global;
                this.retryCommandSave = async () => {
                    if (changed) {
                        await write();
                        changed = false;
                    }
                    // Preserve unrelated preferences saved while the script or retry was waiting.
                    const current = connection.settings;
                    const extensions = fields(current?.extension_settings);
                    const variables = fields(extensions.variables);
                    if (!current || connection.stale) throw new Error('Reload settings in AI before retrying.');
                    if (JSON.stringify(variables.global) !== JSON.stringify(original)) {
                        this.globalConflict = true;
                        throw new Error(
                            'Global variables changed elsewhere. Keep the newer values to discard this script’s global changes.',
                        );
                    }
                    const next = {
                        ...current,
                        extension_settings: { ...extensions, variables: { ...variables, global } },
                    };
                    if (!(await connection.savePreferences(current, next)))
                        throw new Error('Global variables could not be saved. Check your settings before retrying.');
                    this.retryCommandSave = undefined;
                };
            }
            if (saveFailure) throw saveFailure;
            if (this.retryCommandSave) await this.retryCommandSave();
            else if (changed) await write();
        });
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
                    (name) => (this.speaker = name),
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
