<script lang="ts">
    import Users from '@lucide/svelte/icons/users';
    import Upload from '@lucide/svelte/icons/upload';
    import Download from '@lucide/svelte/icons/download';
    import FileText from '@lucide/svelte/icons/file-text';
    import History from '@lucide/svelte/icons/history';
    import MessageSquarePlus from '@lucide/svelte/icons/message-square-plus';
    import NotebookPen from '@lucide/svelte/icons/notebook-pen';
    import ScrollText from '@lucide/svelte/icons/scroll-text';
    import Pencil from '@lucide/svelte/icons/pencil';
    import Trash2 from '@lucide/svelte/icons/trash-2';
    import X from '@lucide/svelte/icons/x';
    import { Dialog } from 'bits-ui';
    import { tick } from 'svelte';
    import { toast } from 'svelte-sonner';
    import { saveCopy, type readBackup } from './chat-copies.ts';
    import { exportChat, rememberChat, removeChat, renameChat, validTitle } from './chat-files.ts';
    import { hasUnsavedChats, type ChatSession } from './chat-session.svelte.ts';
    import { chatLink, ownerName, type Target } from './chat.ts';
    import type { Connection } from './connection.svelte.ts';
    import { summaryEnabled } from './summary.ts';
    import BookSelect from './BookSelect.svelte';

    let {
        connection,
        current,
        session,
        busy = $bindable(),
        changed,
        editGroup,
    }: {
        connection: Connection;
        current?: Target;
        session?: Promise<ChatSession>;
        busy: boolean;
        editGroup: (id: string) => void;
        changed: (next: Target | undefined, previous?: Target) => void;
    } = $props();

    let selected = $state.raw<Target>();
    let editing = $state.raw<{
        Editor: typeof import('./AuthorsNote.svelte').default;
        chat: ChatSession;
        name: string;
        avatar?: string;
        source: Promise<ChatSession>;
    }>();
    let action = $state<'options' | 'rename' | 'delete' | 'restore'>('options');
    let title = $state('');
    let field = $state<HTMLInputElement>();
    let error = $state('');

    export function showOptions(chat: Target) {
        if (busy) return;
        error = '';
        selected = chat;
        action = 'options';
        title = chat.file;
    }

    export function showBackups(avatar: string) {
        if (busy) return;
        error = '';
        selected = { avatar, file: '' };
        action = 'restore';
    }

    function restore({ avatar, group }: Target, copy: ReturnType<typeof readBackup>) {
        const from = location.href;
        void run(async () => {
            const file = await saveCopy(avatar ?? '', copy, 'Restored', undefined, undefined, group);
            const active = await session?.catch(() => undefined);
            if (location.href !== from || active?.hasDraft) {
                toast.success('Restored ' + file + '. Open it from the chat list.');
                return;
            }
            changed({ avatar, file, group });
            if (avatar) await rememberChat(avatar, file);
        }, 'Could not confirm the restore. Check the chat list before trying again.');
    }

    async function run(task: () => Promise<void>, failure: string) {
        if (busy) return;
        busy = true;
        error = '';
        try {
            await task();
            selected = undefined;
        } catch (reason) {
            const message = selected?.group && reason instanceof Error && reason.message ? reason.message : failure;
            if (selected) error = message;
            else toast.error(message);
        } finally {
            busy = false;
        }
    }

    function editPrompt(label: 'Author’s Note' | 'Summary', chat: ChatSession, name: string, avatar?: string) {
        const source = session;
        if (!source) return;
        void run(
            async () => {
                const { default: Editor } =
                    label === 'Summary' ? await import('./Summary.svelte') : await import('./AuthorsNote.svelte');
                if (source === session && connection.ready && !(label === 'Summary' && chat.backgroundSummary))
                    editing = { Editor, chat, name, avatar, source };
            },
            'Could not open ' + label + '. Reload the page and try again.',
        );
    }

    export function openGroup(group: string, existing?: string) {
        openChat('', existing, group);
    }

    export function openChat(avatar: string, existing?: string, group?: string) {
        if (busy) return;
        if (current && hasUnsavedChats(current)) {
            toast.error('Stop the reply and finish saving before switching chats.');
            return;
        }
        if (existing !== undefined) return changed(group ? { group, file: existing } : { avatar, file: existing });
        void run(async () => {
            if (!connection.ready) await connection.load();
            if (!connection.settings || connection.stale || connection.pending) throw new Error();
            if (group) {
                const { newGroupChat } = await import('./group-files.ts');
                const file = await newGroupChat(group, connection.settings);
                return changed({ group, file });
            }
            const { createChat } = await import('./new-chat.ts');
            const file = await createChat(avatar, connection.settings);
            changed({ avatar, file });
        }, 'Could not start a chat. Check your settings and recent chats before trying again.');
    }

    function importHistory(group: string, source?: File) {
        if (!source || (current && hasUnsavedChats(current))) return;
        const from = location.href;
        void run(async () => {
            const { importGroupChat } = await import('./group-files.ts');
            const file = await importGroupChat(group, source);
            const active = await session?.catch(() => undefined);
            if (from !== location.href || active?.hasDraft) {
                toast.success('Imported ' + file + '. Open it from the chat list.');
                return;
            }
            changed({ group, file });
        }, 'Could not import that group chat.');
    }

    function submit(chat: Target) {
        if (hasUnsavedChats(chat)) return;
        if (action === 'delete') {
            void run(async () => {
                await removeChat(chat, connection.settings);
                changed(undefined, chat);
            }, 'Could not confirm deletion. Check the chat list.');
        } else if (action === 'rename') {
            const name = title.trim();
            if (!validTitle(name)) {
                error = 'Use a shorter title without filename symbols such as / or ?.';
                return;
            }
            void run(async () => {
                changed(await renameChat(chat, name), chat);
            }, 'Could not rename this chat. The title may already be in use.');
        }
    }
</script>

<Dialog.Root
    open={!!selected}
    onOpenChange={(open) => {
        if (!open && !busy) selected = undefined;
    }}
>
    <Dialog.Portal>
        <Dialog.Overlay class="fixed inset-0 z-10 bg-black/55" />
        <Dialog.Content
            class={[
                'fixed top-1/2 left-1/2 z-10 max-h-[90dvh] -translate-1/2 overflow-auto rounded-[15px] border border-edge bg-glass p-5 shadow-xl backdrop-blur-md',
                action === 'restore' ? 'w-[min(30rem,92vw)]' : 'w-[min(24rem,92vw)]',
            ]}
        >
            {#if selected}
                {const chat = $derived(selected)}
                {const name = $derived(ownerName(chat.avatar, chat.group))}
                <div class="flex items-center justify-between gap-2">
                    <Dialog.Title class="font-semibold">
                        {action === 'delete'
                            ? 'Delete chat?'
                            : action === 'rename'
                              ? 'Rename chat'
                              : action === 'restore'
                                ? 'Restore backup'
                                : 'Chat options'}
                    </Dialog.Title>
                    <Dialog.Close disabled={busy} class="drawer-action -my-2 -mr-2" aria-label="Close">
                        <X size={18} />
                    </Dialog.Close>
                </div>
                <Dialog.Description class="mt-2 text-sm wrap-anywhere text-soft">
                    {#if action === 'restore'}
                        Choose from all backups. This creates a new chat with
                        <strong class="text-ink">{name}</strong> and keeps your existing chats.
                    {:else}
                        {chat.file}
                    {/if}
                </Dialog.Description>
                {#if hasUnsavedChats(chat) || (action === 'restore' && current && hasUnsavedChats(current))}
                    <p role="status" class="mt-4">
                        Stop the reply and finish saving before changing or exporting this chat.
                    </p>
                {:else if action === 'restore'}
                    {#await import('./ChatBackups.svelte')}
                        <p role="status" class="mt-4">Loading backups…</p>
                    {:then backups}
                        <backups.default {busy} restore={(copy) => restore(chat, copy)} />
                    {:catch}
                        <p role="alert" class="mt-4">Could not open backups. Reload the page and try again.</p>
                    {/await}
                {:else if action === 'options'}
                    <fieldset disabled={busy} class="mt-3 border-t border-edge pt-2 text-sm">
                        {#if session && current && chatLink(current) === chatLink(chat)}
                            {#await session then active}
                                {#if active.metadata}
                                    {const blocked = $derived(
                                        !connection.ready ||
                                            connection.stale ||
                                            !!connection.loading ||
                                            !!connection.pending ||
                                            connection.inspecting,
                                    )}
                                    <button
                                        class="chat-option"
                                        disabled={blocked}
                                        onclick={() => editPrompt('Author’s Note', active, name, chat.avatar)}
                                    >
                                        <NotebookPen size={18} />Author’s Note
                                    </button>
                                    {#if connection.settings && summaryEnabled(connection.settings)}
                                        {#if active.backgroundSummary}
                                            <div class="flex min-h-11 items-center gap-3 px-2">
                                                <ScrollText size={18} />
                                                <span role="status" class="grow">Updating summary…</span>
                                                <button
                                                    class="min-h-11 px-2 text-accent"
                                                    onclick={() => active.backgroundSummary?.abort()}
                                                >
                                                    Stop
                                                </button>
                                            </div>
                                        {:else}
                                            <button
                                                class="chat-option"
                                                disabled={blocked}
                                                onclick={() => editPrompt('Summary', active, name)}
                                            >
                                                <ScrollText size={18} />Summary
                                            </button>
                                        {/if}
                                    {/if}
                                    <div class="my-2">
                                        <BookSelect
                                            label="Chat lorebook"
                                            names={connection.worldNames}
                                            value={active.world}
                                            disabled={blocked}
                                            change={(name) => {
                                                selected = undefined;
                                                active.setWorld(name);
                                            }}
                                        />
                                    </div>
                                {/if}
                            {:catch}
                                <p class="my-2 text-soft">Open this chat to change its settings.</p>
                            {/await}
                        {/if}
                        {#if chat.group}
                            <button
                                class="chat-option"
                                onclick={() => {
                                    editGroup(chat.group!);
                                    selected = undefined;
                                }}
                            >
                                <Users size={18} /> Edit group
                            </button>
                            <label class="chat-option relative">
                                <Upload size={18} /> Import group chat
                                <input
                                    class="absolute inset-0 w-full cursor-pointer opacity-0"
                                    type="file"
                                    accept=".jsonl"
                                    aria-label="Import group chat"
                                    onchange={(event) => {
                                        importHistory(chat.group!, event.currentTarget.files?.[0]);
                                        event.currentTarget.value = '';
                                    }}
                                />
                            </label>
                        {/if}
                        {#if chat.avatar || chat.group}
                            <button
                                class="chat-option text-accent"
                                onclick={() => (chat.group ? openGroup(chat.group) : openChat(chat.avatar!))}
                            >
                                <MessageSquarePlus size={18} /> New chat with {name}
                            </button>
                            <button
                                class="chat-option"
                                onclick={async () => {
                                    action = 'rename';
                                    await tick();
                                    field?.select();
                                }}
                            >
                                <Pencil size={18} /> Rename chat
                            </button>
                        {/if}
                        <button
                            class="chat-option"
                            onclick={() => run(() => exportChat(chat, 'jsonl'), 'Could not export this chat.')}
                        >
                            <Download size={18} /> Export JSONL
                        </button>
                        <button
                            class="chat-option"
                            onclick={() => run(() => exportChat(chat, 'txt'), 'Could not export text. Try JSONL.')}
                        >
                            <FileText size={18} /> Export text
                        </button>
                        {#if chat.avatar || chat.group}
                            <button class="chat-option" onclick={() => (action = 'restore')}>
                                <History size={18} /> Restore backup
                            </button>
                            <button class="chat-option" onclick={() => (action = 'delete')}>
                                <Trash2 size={18} /> Delete chat
                            </button>
                        {/if}
                    </fieldset>
                {:else}
                    <form
                        class="mt-4"
                        onsubmit={(event) => {
                            event.preventDefault();
                            submit(chat);
                        }}
                    >
                        {#if action === 'rename'}
                            <label class="text-sm">
                                Chat title<input
                                    class="field text-base"
                                    disabled={busy}
                                    bind:this={field}
                                    bind:value={title}
                                    required
                                />
                            </label>
                        {:else}
                            <p class="text-sm">This permanently removes the saved conversation with {name}.</p>
                        {/if}
                        <div class="mt-5 flex justify-end gap-4 text-sm">
                            <Dialog.Close disabled={busy}>Cancel</Dialog.Close>
                            <button
                                class="primary"
                                disabled={
                                    busy || (action === 'rename' && (!title.trim() || title.trim() === chat.file))
                                }
                            >
                                {action === 'rename' ? 'Rename' : 'Delete'}
                            </button>
                        </div>
                    </form>
                {/if}
                {#if error}<p role="alert" class="mt-3 text-sm text-accent">{error}</p>{/if}
            {/if}
        </Dialog.Content>
    </Dialog.Portal>
</Dialog.Root>

{#if editing}
    <editing.Editor
        {connection}
        chat={editing.chat}
        name={editing.name}
        avatar={editing.avatar}
        moved={editing.source !== session}
        close={() => (editing = undefined)}
    />
{/if}
