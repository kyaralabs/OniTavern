<script lang="ts">
    import X from '@lucide/svelte/icons/x';
    import { Dialog } from 'bits-ui';
    import { untrack } from 'svelte';
    import { toast } from 'svelte-sonner';
    import { noteChanges, noteDraft, noteSchedule } from './authors-note.ts';
    import type { ChatSession } from './chat-session.svelte.ts';
    import type { Connection } from './connection.svelte.ts';
    import { writingSettings } from './solo.ts';
    import { tokenCounter } from './token-counter.ts';
    import WritingGroup from './WritingGroup.svelte';

    let {
        connection,
        chat,
        avatar,
        name,
        moved,
        close,
    }: {
        connection: Connection;
        chat: ChatSession;
        avatar?: string;
        name: string;
        moved: boolean;
        close: () => void;
    } = $props();

    const saved = untrack(() => connection.settings!);
    const counter = tokenCounter(writingSettings(saved));
    let original = $state.raw(untrack(() => noteDraft(saved, chat.metadata!, avatar)));
    const draft = $state(untrack(() => structuredClone(original)));
    let busy = $state(false);
    let error = $state('');
    const stale = $derived(moved || connection.stale || saved !== connection.settings);
    const dirty = $derived(!!chat.saveError || JSON.stringify(draft) !== JSON.stringify(original));
    const inputs = $derived(chat.messages.filter((row) => row.is_user).length);
    const schedule = $derived(noteSchedule(draft.chat.note_interval, inputs));
    const scheduleText = $derived(
        !schedule
            ? 'Off'
            : draft.chat.note_interval === 1
              ? 'Every reply'
              : schedule.due
                ? 'Due now'
                : schedule.remaining === 1
                  ? 'After your next message'
                  : 'After ' + schedule.remaining + ' more messages from you',
    );
    const field = 'field text-base sm:text-sm';
    const id = $props.id();

    function numberLimits(value: number, previous: number) {
        const changed = !Object.is(value, previous);
        return {
            min: changed ? 0 : undefined,
            max: changed ? 9999 : undefined,
            step: changed ? 1 : 'any',
            required: changed,
            oninvalid(event: Event) {
                const group = (event.target as HTMLInputElement).closest('details');
                if (group) group.open = true;
            },
        };
    }

    function cancel() {
        if (busy) return;
        if (
            !dirty ||
            confirm(
                chat.saveError
                    ? 'The chat still needs a save. Retry from the chat and discard any unsaved settings?'
                    : 'Discard unsaved changes to Author’s Note?',
            )
        )
            close();
    }

    async function save(event: SubmitEvent) {
        event.preventDefault();
        if (busy || !dirty || stale || connection.pending || chat.pending) return;
        busy = true;
        error = '';
        try {
            const changes = noteChanges(saved, original, draft, chat.metadata!, avatar);
            const writeChat = !!chat.saveError || Object.keys(changes.chat).length > 0;
            if (writeChat) {
                const ok = await chat.saveMetadata(changes.chat);
                // The writer holds these changes even after a failure. Retry them
                // with any further edits, without duplicating a successful save.
                original = { ...original, chat: $state.snapshot(draft.chat) };
                if (!ok) {
                    error = chat.saveError;
                    return;
                }
            }
            if (changes.settings && !(await connection.savePreferences(saved, changes.settings))) {
                error = (writeChat ? 'Chat saved. ' : '') + 'Could not save note settings. Your edits are still here.';
                return;
            }
            toast.success('Author’s Note saved.');
            close();
        } finally {
            busy = false;
        }
    }
</script>

<svelte:window
    onbeforeunload={(event) => {
        if (busy || dirty) event.preventDefault();
    }}
/>

{#snippet textArea(scope: 'chat' | 'character' | 'defaults', label: string)}
    {const value = $derived(scope === 'character' ? draft.character.prompt : draft[scope].note_prompt)}
    <div>
        <div class="flex items-center justify-between gap-2">
            <label class="font-medium" for="{id}-{scope}">{label}</label>
            <span class="text-xs text-soft tabular-nums">≈ {counter.getTokenCount(value).toLocaleString()} tokens</span>
        </div>
        <textarea
            id="{id}-{scope}"
            class="field block h-auto resize-y py-2 text-base sm:h-auto sm:text-sm"
            rows={scope === 'chat' ? 5 : 3}
            placeholder={scope === 'chat' ? 'Guide the next reply, set the tone or remind the AI of a detail…' : ''}
            {value}
            oninput={(event) => {
                if (scope === 'character') draft.character.prompt = event.currentTarget.value;
                else draft[scope].note_prompt = event.currentTarget.value;
            }}
        ></textarea>
    </div>
{/snippet}

{#snippet placement(scope: 'chat' | 'defaults')}
    {const note = $derived(draft[scope])}
    {const defaults = $derived(scope === 'defaults')}
    <label class="flex min-h-11 items-center gap-2">
        <span class="grow">
            Interval
            <span class="block text-xs text-soft">
                0 turns it off. 1 uses every reply. Higher values count your messages.
            </span>
        </span>
        <input
            type="number"
            aria-label={defaults ? 'Default interval' : 'Interval'}
            class="field mt-0 w-22 shrink-0 text-base sm:text-sm"
            {...numberLimits(note.note_interval, original[scope].note_interval)}
            bind:value={note.note_interval}
        />
    </label>
    <label class="block">
        Position
        <select
            class={field}
            aria-label={defaults ? 'Default position' : 'Position'}
            bind:value={note.note_position}
            onchange={() => {
                // Do not save an invalid depth when switching to a position that hides the field.
                const depth = note.note_depth;
                if (!Number.isInteger(depth) || depth < 0 || depth > 9999) note.note_depth = original[scope].note_depth;
            }}
        >
            <option value={1}>In the chat</option>
            <option value={2}>Before the main prompt</option>
            <option value={0}>After the main prompt</option>
        </select>
    </label>
    <div class="flex gap-3">
        {#if note.note_position === 1}
            <label class="min-w-0 flex-1">
                Depth
                <input
                    type="number"
                    aria-label={defaults ? 'Default depth' : 'Depth'}
                    class={field}
                    {...numberLimits(note.note_depth, original[scope].note_depth)}
                    bind:value={note.note_depth}
                />
            </label>
        {/if}
        <label class="min-w-0 flex-1">
            Role
            <select class={field} aria-label={defaults ? 'Default role' : 'Role'} bind:value={note.note_role}>
                <option value={0}>System</option>
                <option value={1}>User</option>
                <option value={2}>Assistant</option>
            </select>
        </label>
    </div>
    {#if note.note_position === 1}
        <p class="text-xs text-soft">Depth counts back from the end of the chat. 0 puts the note last.</p>
    {/if}
{/snippet}

<Dialog.Root
    open
    onOpenChange={(open) => {
        if (!open) cancel();
    }}
>
    <Dialog.Portal>
        <Dialog.Overlay class="fixed inset-0 z-30 bg-black/55" />
        <Dialog.Content
            class="fixed top-1/2 left-1/2 z-30 flex max-h-[94dvh] w-[min(30rem,96vw)] -translate-1/2 flex-col overflow-hidden rounded-2xl border border-edge bg-glass text-sm shadow-xl backdrop-blur-md"
            onInteractOutside={(event) => {
                if (busy || dirty) event.preventDefault();
            }}
            onEscapeKeydown={(event) => {
                event.preventDefault();
                cancel();
            }}
        >
            <div class="mx-4 flex min-h-15 shrink-0 items-center gap-3 border-b border-edge sm:mx-5">
                <div class="min-w-0 grow">
                    <Dialog.Title class="text-base font-semibold">Author’s Note</Dialog.Title>
                    <Dialog.Description class="truncate text-[13px] text-soft">{chat.file}</Dialog.Description>
                </div>
                <button class="drawer-action -mr-2" aria-label="Close" disabled={busy} onclick={cancel}>
                    <X size={18} />
                </button>
            </div>
            <form class="flex min-h-0 flex-col" onsubmit={save}>
                <div class="min-h-0 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5">
                    <fieldset disabled={busy} class="min-w-0 space-y-3">
                        {@render textArea('chat', 'Chat note')}
                        {#if draft.character.useChara && draft.character.position === 0}
                            <p class="text-[13px] text-accent">The character note replaces this text for {name}.</p>
                        {/if}
                        <div class="overflow-hidden rounded-xl border border-edge">
                            <WritingGroup title="Advanced" hint={scheduleText}>
                                {@render placement('chat')}
                                <label class="flex min-h-11 items-center gap-2">
                                    <input type="checkbox" class="accent-accent" bind:checked={draft.scan} />
                                    Scan notes for lore
                                </label>
                                <p class="text-xs text-soft">
                                    Applies to all chats. World Info also checks character depth prompts.
                                </p>
                            </WritingGroup>
                            {#if avatar}
                                <WritingGroup
                                    title="Character note"
                                    hint={name + (draft.character.useChara ? ' · On' : ' · Off')}
                                >
                                    <p class="text-[13px] text-soft">
                                        Private to your settings. Applies whenever {name} replies, including in groups.
                                    </p>
                                    {@render textArea('character', 'Private note')}
                                    <label class="flex min-h-11 items-center gap-2">
                                        <input
                                            type="checkbox"
                                            class="accent-accent"
                                            bind:checked={draft.character.useChara}
                                        />
                                        Use character note
                                    </label>
                                    <label class="block">
                                        Combine with chat note
                                        <select class={field} bind:value={draft.character.position}>
                                            <option value={0}>Replace it</option>
                                            <option value={1}>Add above it</option>
                                            <option value={2}>Add below it</option>
                                        </select>
                                    </label>
                                </WritingGroup>
                            {/if}
                            <WritingGroup title="New chat defaults" hint="Starting text, timing and placement">
                                <p class="text-[13px] text-soft">
                                    Older chats without saved notes also use these defaults. This chat keeps its current
                                    note.
                                </p>
                                {@render textArea('defaults', 'Default note')}
                                {@render placement('defaults')}
                            </WritingGroup>
                        </div>
                    </fieldset>
                </div>
                <div class="shrink-0 border-t border-edge px-4 py-3 sm:px-5">
                    {#if stale}
                        <p role="alert" class="mb-2">
                            Chat or settings changed. Copy your edits and reopen before saving.
                        </p>
                    {:else if error}
                        <p role="alert" class="mb-2">{error}</p>
                    {/if}
                    <div class="flex items-center justify-end gap-3">
                        <button class="min-h-11 px-2" type="button" disabled={busy} onclick={cancel}>Cancel</button>
                        <button
                            class="primary"
                            type="submit"
                            disabled={!dirty || busy || stale || !!connection.pending || !!chat.pending}
                        >
                            {busy ? 'Saving…' : 'Save changes'}
                        </button>
                    </div>
                </div>
            </form>
        </Dialog.Content>
    </Dialog.Portal>
</Dialog.Root>
