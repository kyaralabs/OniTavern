<script lang="ts">
    import Ellipsis from '@lucide/svelte/icons/ellipsis';
    import Eye from '@lucide/svelte/icons/eye';
    import EyeOff from '@lucide/svelte/icons/eye-off';
    import Flag from '@lucide/svelte/icons/flag';
    import GitBranch from '@lucide/svelte/icons/git-branch';
    import Pencil from '@lucide/svelte/icons/pencil';
    import Trash2 from '@lucide/svelte/icons/trash-2';
    import { AlertDialog, Dialog, DropdownMenu } from 'bits-ui';
    import { onDestroy } from 'svelte';
    import AttachmentChips from './AttachmentChips.svelte';
    import AttachmentPicker from './AttachmentPicker.svelte';
    import { messageAttachments } from './attachments.ts';
    import { chatRow } from '../../shared/contracts/responses.ts';
    import type { ChatSession } from './chat-session.svelte.ts';
    import type { Connection } from './connection.svelte.ts';

    let {
        chat,
        connection,
        avatar,
        index,
        hidden,
        extra,
    }: {
        chat: ChatSession;
        connection: Connection;
        avatar: string;
        index: number;
        hidden: boolean;
        extra?: Record<string, unknown> | null;
    } = $props();

    const disabled = $derived(!!chat.pending || !!chat.saveError);
    const overlay = 'fixed inset-0 z-30 bg-black/55';
    const panel =
        'fixed top-1/2 left-1/2 z-30 max-h-[90dvh] -translate-1/2 overflow-auto rounded-[15px] border border-edge bg-glass p-5 shadow-xl backdrop-blur-md';
    const item = 'chat-option cursor-pointer text-sm data-highlighted:bg-ink/8';
    const checkpoint = $derived(typeof extra?.bookmark_link === 'string' ? extra.bookmark_link : '');
    const branches = $derived(
        Array.isArray(extra?.branches)
            ? [...new Set(extra.branches.filter((name): name is string => typeof name === 'string' && !!name))]
            : [],
    );
    let naming = $state(false);
    let title = $state('');
    let deleting = $state(false);
    let editing = $state<'message' | 'reasoning'>();
    let reasoningInput = $state<HTMLTextAreaElement>();
    let text = $state('');
    let reasoning = $state('');
    let translated = $state(false);
    let error = $state('');
    let files = $state.raw<File[]>([]);
    let removed = $state.raw<number[]>([]);
    let checking = $state(false);
    let existing = $state.raw<ReturnType<typeof messageAttachments>>();
    let loading = $state.raw<AbortController>();

    export function edit(reasoningFirst = false) {
        if (disabled) return;
        const { mes, extra } = chatRow.parse(chat.messages[index]);
        files = [];
        removed = [];
        existing = messageAttachments(extra, connection.settings?.power_user?.media_display);
        text = mes ?? '';
        reasoning = typeof extra?.reasoning === 'string' ? extra.reasoning : '';
        translated = !!(extra?.display_text || extra?.reasoning_display_text);
        error = '';
        editing = reasoningFirst ? 'reasoning' : 'message';
    }

    function editShortcut(event: KeyboardEvent) {
        if (
            event.key !== 'Enter' ||
            !event.ctrlKey ||
            event.altKey ||
            event.metaKey ||
            event.shiftKey ||
            event.isComposing
        )
            return;
        event.preventDefault();
        if (!event.repeat && event.target instanceof HTMLTextAreaElement) event.target.form?.requestSubmit();
    }

    async function submit(event: SubmitEvent) {
        event.preventDefault();
        if (disabled || loading || checking) return;
        error = '';
        loading = new AbortController();
        try {
            const { editMessage } = await import('./edit-message.ts');
            if (!connection.settings || connection.stale) throw new Error('Reload settings before editing.');
            await editMessage(
                chat,
                index,
                avatar,
                connection.settings,
                text,
                reasoning,
                { files, removed },
                loading.signal,
            );
            files = [];
            editing = undefined;
        } catch (cause) {
            error = cause instanceof Error ? cause.message : 'Could not edit this message.';
        } finally {
            loading = undefined;
        }
    }

    const expanded = $derived(connection.settings?.power_user?.expand_message_actions);
    const actions = $derived([
        {
            label: 'Branch from here',
            Icon: GitBranch,
            run: async () => {
                const failure = await chat.fork(avatar, index);
                if (failure) chat.error = failure;
            },
        },
        {
            label: checkpoint ? 'Replace checkpoint' : 'Create checkpoint',
            Icon: Flag,
            run: () => {
                error = '';
                title = '';
                naming = true;
            },
        },
        {
            label: hidden ? 'Show in prompt' : 'Hide from prompt',
            Icon: hidden ? Eye : EyeOff,
            run: () => chat.toggleHidden(index),
        },
        { label: 'Delete message', Icon: Trash2, run: () => (deleting = true) },
    ]);

    onDestroy(() => loading?.abort());
</script>

<div class="mes_buttons -my-1 -mr-2 ml-auto flex flex-wrap justify-end">
    {#if checkpoint}
        <button
            class="drawer-action text-accent"
            aria-label="Open checkpoint"
            title={'Open ' + checkpoint}
            {disabled}
            onclick={() => chat.openLinked(avatar, checkpoint)}
        >
            <Flag size={16} fill="currentColor" />
        </button>
    {/if}
    {#if expanded}
        {#each actions as { label, Icon, run } (label)}
            <button class="drawer-action" aria-label={label} title={label} {disabled} onclick={run}>
                <Icon size={16} />
            </button>
        {/each}
    {/if}
    {#if !expanded || branches.length}
        <DropdownMenu.Root>
            <DropdownMenu.Trigger class="drawer-action" aria-label="Message actions" title="Message actions" {disabled}>
                <Ellipsis size={18} />
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
                <DropdownMenu.Content
                    align="end"
                    sideOffset={4}
                    collisionPadding={8}
                    class="z-20 max-h-[var(--bits-dropdown-menu-content-available-height)] w-56 overflow-y-auto rounded-xl border border-edge bg-glass p-1.5 shadow-xl backdrop-blur-xl"
                >
                    {#if !expanded}
                        {#each actions as { label, Icon, run } (label)}
                            <DropdownMenu.Item class={item} onSelect={run}>
                                <Icon size={17} /> {label}
                            </DropdownMenu.Item>
                        {/each}
                    {/if}
                    {#if branches.length}
                        <DropdownMenu.Group>
                            <DropdownMenu.GroupHeading
                                class="mt-1 border-t border-edge px-2 pt-3 pb-1 text-xs text-soft"
                            >
                                Open branch
                            </DropdownMenu.GroupHeading>
                            {#each branches as file (file)}
                                <DropdownMenu.Item class={item} onSelect={() => chat.openLinked(avatar, file)}>
                                    <GitBranch size={16} /><span class="truncate" title={file}>{file}</span>
                                </DropdownMenu.Item>
                            {/each}
                        </DropdownMenu.Group>
                    {/if}
                </DropdownMenu.Content>
            </DropdownMenu.Portal>
        </DropdownMenu.Root>
    {/if}
    <button class="drawer-action" aria-label="Edit message" title="Edit message" {disabled} onclick={() => edit()}>
        <Pencil size={16} />
    </button>
</div>

{#if naming}
    <Dialog.Root
        open
        onOpenChange={(open) => {
            if (!chat.pending) naming = open;
        }}
    >
        <Dialog.Portal>
            <Dialog.Overlay class={overlay} />
            <Dialog.Content class={[panel, 'w-[min(24rem,92vw)]']}>
                <Dialog.Title class="font-semibold">Create checkpoint</Dialog.Title>
                <Dialog.Description class="mt-2 text-sm text-soft">
                    Save a copy through this message and stay in this chat.
                    {#if checkpoint}The flag will move to the new copy. The previous chat will stay in your list.{/if}
                </Dialog.Description>
                <form
                    class="mt-4 grid gap-4 text-sm"
                    onsubmit={async (event) => {
                        event.preventDefault();
                        if (disabled) return;
                        error = (await chat.fork(avatar, index, title)) ?? '';
                        if (!error) naming = false;
                    }}
                >
                    <label>
                        Checkpoint name
                        <input class="field text-base" placeholder="Name automatically" bind:value={title} {disabled} />
                    </label>
                    {#if error}<p role="alert" class="text-accent">{error}</p>{/if}
                    <div class="flex justify-end gap-4">
                        <Dialog.Close {disabled}>Cancel</Dialog.Close>
                        <button class="primary" {disabled}>Create checkpoint</button>
                    </div>
                </form>
            </Dialog.Content>
        </Dialog.Portal>
    </Dialog.Root>
{/if}

{#if editing}
    <Dialog.Root
        open
        onOpenChange={(open) => {
            if (!open && !loading && !checking) {
                editing = undefined;
                files = [];
            }
        }}
    >
        <Dialog.Portal>
            <Dialog.Overlay class={overlay} />
            <Dialog.Content
                class={[panel, 'w-[min(36rem,94vw)]']}
                onOpenAutoFocus={(event) => {
                    if (editing === 'reasoning') {
                        event.preventDefault();
                        reasoningInput?.focus();
                    }
                }}
            >
                <Dialog.Title class="font-semibold">Edit message</Dialog.Title>
                <Dialog.Description class="mt-1 text-sm text-soft">
                    {translated
                        ? 'Changing either field clears its saved translation.'
                        : 'Clear the reasoning field to remove the block.'}
                </Dialog.Description>
                <form class="mt-4 grid gap-3 text-sm" onsubmit={submit}>
                    <label>
                        Message<textarea
                            data-markdown
                            onkeydown={editShortcut}
                            class="field h-auto resize-y py-2 text-base sm:h-auto"
                            rows="5"
                            readonly={!!loading}
                            bind:value={text}
                        ></textarea>
                    </label>
                    <label>
                        Reasoning<textarea
                            bind:this={reasoningInput}
                            onkeydown={editShortcut}
                            class="field h-auto resize-y py-2 text-base sm:h-auto"
                            rows="3"
                            readonly={!!loading}
                            bind:value={reasoning}
                            placeholder="Optional"
                        ></textarea>
                    </label>
                    <AttachmentChips {existing} bind:removed bind:files disabled={!!loading || checking} />
                    {#if error}<p role="alert" class="text-accent">{error}</p>{/if}
                    <div class="flex justify-end gap-4">
                        <div class="mr-auto">
                            <AttachmentPicker bind:error bind:files bind:checking disabled={!!loading} />
                        </div>
                        <Dialog.Close disabled={!!loading || checking}>Cancel</Dialog.Close>
                        <button class="primary" disabled={disabled || !!loading || checking}>Save changes</button>
                    </div>
                </form>
            </Dialog.Content>
        </Dialog.Portal>
    </Dialog.Root>
{/if}

{#if deleting}
    <AlertDialog.Root open onOpenChange={(open) => (deleting = open)}>
        <AlertDialog.Portal>
            <AlertDialog.Overlay class={overlay} />
            <AlertDialog.Content class={[panel, 'w-[min(24rem,92vw)]']}>
                <AlertDialog.Title class="font-semibold">Delete message?</AlertDialog.Title>
                <AlertDialog.Description class="mt-2 text-sm text-soft">
                    {#if chat.deletionStart(index) < index}
                        This permanently removes the message, its swipes and the tool calls immediately before it.
                    {:else}
                        This permanently removes the message and all its swipes. Later messages stay in the chat.
                    {/if}
                </AlertDialog.Description>
                <div class="mt-5 flex justify-end gap-4 text-sm">
                    <AlertDialog.Cancel>Cancel</AlertDialog.Cancel>
                    <AlertDialog.Action
                        class="primary"
                        {disabled}
                        onclick={() => {
                            deleting = false;
                            chat.deleteMessage(index);
                        }}
                    >
                        Delete message
                    </AlertDialog.Action>
                </div>
            </AlertDialog.Content>
        </AlertDialog.Portal>
    </AlertDialog.Root>
{/if}
