<script lang="ts">
    import X from '@lucide/svelte/icons/x';
    import { Dialog } from 'bits-ui';
    import { untrack } from 'svelte';
    import { toast } from 'svelte-sonner';
    import type { ChatSession } from './chat-session.svelte.ts';
    import type { Connection } from './connection.svelte.ts';
    import { completionSettings } from './solo.ts';
    import { summarySuggestions } from './summary-budget.ts';
    import { defaultPrompt, summaryChanges, summarySettings } from './summary.ts';
    import WritingGroup from './WritingGroup.svelte';

    let {
        connection,
        chat,
        moved,
        close,
    }: {
        connection: Connection;
        chat: ChatSession;
        moved: boolean;
        close: () => void;
    } = $props();

    const saved = untrack(() => connection.settings!);
    const original = summarySettings(saved);
    const draft = $state(structuredClone(original));
    let current = $state.raw(untrack(() => chat.currentSummary()));
    let text = $state(untrack(() => current.value));
    let busy = $state<'save' | 'restore' | 'generate'>();
    let error = $state('');
    const stale = $derived(moved || connection.stale || saved !== connection.settings);
    const dirty = $derived(
        !!chat.saveError || text !== current.value || JSON.stringify(draft) !== JSON.stringify(original),
    );
    const blocked = $derived(!!busy || stale || !!connection.pending || !!connection.loading || !!chat.pending);
    const unavailable = $derived(
        !chat.messages.length
            ? 'Add a message before writing or generating a summary.'
            : chat.unsupportedMessages
              ? 'Use the current interface to summarize this chat.'
              : !connection.active || connection.dirty || connection.modelProblem
                ? 'Check your connection in AI before generating a summary.'
                : '',
    );
    const field = 'field text-base sm:text-sm';
    const id = $props.id();
    const builders = ['Classic', 'Raw, blocking', 'Raw, non-blocking'];
    const positions = ['After the main prompt', 'In the chat', 'Before the main prompt'];
    const timing = $derived(
        !draft.promptInterval
            ? 'Off'
            : (draft.promptInterval === 1 ? 'Every message' : 'Every ' + draft.promptInterval + ' messages') +
                  (draft.promptForceWords ? ' or ' + draft.promptForceWords + ' words' : ''),
    );
    const limits = {
        promptInterval: [0, original.promptMaxInterval, original.promptIntervalStep],
        promptForceWords: [0, original.promptMaxForceWords, original.promptForceWordsStep],
        promptWords: [original.promptMinWords, original.promptMaxWords, original.promptWordsStep],
        overrideResponseLength: [
            original.overrideResponseLengthMin,
            original.overrideResponseLengthMax,
            original.overrideResponseLengthStep,
        ],
        maxMessagesPerRequest: [
            original.maxMessagesPerRequestMin,
            original.maxMessagesPerRequestMax,
            original.maxMessagesPerRequestStep,
        ],
        depth: [0, 9999, 1],
    };

    function suggest(key: 'promptInterval' | 'promptForceWords') {
        const values = summarySuggestions(chat.messages, completionSettings(saved, connection.models), draft);
        if (values) draft[key] = values[key];
        else toast.info('Add some text to the chat before requesting a suggestion.');
    }

    function cancel() {
        if (busy) return;
        if (
            !dirty ||
            confirm(
                chat.saveError
                    ? 'The chat still needs a save. Retry from the chat and discard any unsaved settings?'
                    : 'Discard unsaved summary changes?',
            )
        )
            close();
    }

    async function update(action: 'restore' | 'generate') {
        if (blocked || dirty) return;
        if (action === 'restore' && !confirm('Remove the current summary? The previous one will be used if available.'))
            return;
        busy = action;
        error = '';
        try {
            if (action === 'restore') {
                if (!(await chat.saveSummary(null))) error = chat.saveError;
            } else await chat.summarize();
        } catch (reason) {
            if (!(reason instanceof Error && reason.name === 'AbortError'))
                error = reason instanceof Error ? reason.message : 'Could not generate a summary.';
        } finally {
            // The chat writer keeps the new summary even when the save needs a retry.
            current = chat.currentSummary();
            text = current.value;
            busy = undefined;
        }
    }

    async function save(event: SubmitEvent) {
        event.preventDefault();
        if (blocked || !dirty) return;
        busy = 'save';
        error = '';
        try {
            const settings = summaryChanges(saved, original, $state.snapshot(draft));
            if (text !== current.value) {
                const ok = await chat.saveSummary(text);
                current = chat.currentSummary();
                if (!ok) return;
            } else if (chat.saveError) {
                chat.retrySave();
                await chat.pending;
                if (chat.saveError) return;
            }
            if (settings && !(await connection.savePreferences(saved, settings))) {
                error = 'Could not save summary settings. Your edits are still here.';
                return;
            }
            toast.success('Summary changes saved.');
            close();
        } finally {
            busy = undefined;
        }
    }
</script>

<svelte:window
    onbeforeunload={(event) => {
        if (busy || dirty) event.preventDefault();
    }}
/>

{#snippet numberField(key: keyof typeof limits, label: string, hint: string)}
    {const changed = $derived(!Object.is(draft[key], original[key]))}
    <div class="flex items-center gap-2">
        <label class="min-w-0 grow" for="{id}-{key}">
            {label}
            <span class="block text-xs text-soft">{hint}</span>
        </label>
        {#if key === 'promptInterval' || key === 'promptForceWords'}
            <button
                type="button"
                class="min-h-11 text-[13px] text-accent"
                aria-label={'Suggest ' + (key === 'promptInterval' ? 'message interval' : 'word threshold')}
                onclick={() => suggest(key)}
            >
                Suggest
            </button>
        {/if}
        <input
            id="{id}-{key}"
            aria-label={label}
            type="number"
            class="field mt-0 w-22 shrink-0 text-base sm:text-sm"
            min={changed ? limits[key][0] : undefined}
            max={changed ? limits[key][1] : undefined}
            step={changed ? limits[key][2] : 'any'}
            required={changed}
            oninvalid={(event) => {
                const group = event.currentTarget.closest('details');
                if (group) group.open = true;
            }}
            bind:value={draft[key]}
        />
    </div>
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
                    <Dialog.Title class="text-base font-semibold">Summary</Dialog.Title>
                    <Dialog.Description class="truncate text-[13px] text-soft">{chat.file}</Dialog.Description>
                </div>
                <button class="drawer-action -mr-2" aria-label="Close" disabled={!!busy} onclick={cancel}>
                    <X size={18} />
                </button>
            </div>
            <form class="flex min-h-0 flex-col" onsubmit={save}>
                <div class="min-h-0 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5">
                    <fieldset disabled={!!busy} class="min-w-0">
                        <label class="block font-medium">
                            Current summary
                            <textarea
                                class="field block h-auto resize-y py-2 text-base sm:h-auto sm:text-sm"
                                rows="6"
                                disabled={!chat.messages.length}
                                placeholder="Write what the AI should remember or summarize this chat…"
                                bind:value={text}
                            ></textarea>
                        </label>
                        <div class="mt-2 flex flex-wrap items-center justify-between gap-2">
                            <button
                                type="button"
                                class="min-h-11 rounded-lg bg-ink/8 px-3 font-medium enabled:hover:bg-ink/12 disabled:opacity-50"
                                disabled={blocked || dirty || !!unavailable}
                                onclick={() => update('generate')}
                            >
                                Summarize now
                            </button>
                            {#if current.index >= 0}
                                <button
                                    type="button"
                                    class="min-h-11 text-accent disabled:opacity-50"
                                    disabled={blocked || dirty}
                                    onclick={() => update('restore')}
                                >
                                    Restore previous
                                </button>
                            {/if}
                        </div>
                        {#if dirty && !chat.saveError}
                            <p class="mt-2 text-[13px] text-soft">
                                Save changes before generating or restoring a summary.
                            </p>
                        {:else if current.inactive}
                            <p class="mt-2 text-[13px] text-soft">
                                This summary is saved on the only message. After reopening, it stays out of the next
                                reply. Edit and save it to use it now.
                            </p>
                        {:else if unavailable}
                            <p class="mt-2 text-[13px] text-soft">{unavailable}</p>
                        {/if}
                        <div class="mt-4 flex flex-wrap items-center justify-between gap-x-2 border-t border-edge pt-2">
                            <span class="font-medium">All chats</span>
                            <label class="flex min-h-11 items-center gap-2">
                                <input type="checkbox" class="size-4 accent-accent" bind:checked={draft.memoryFrozen} />
                                Pause automatic updates
                            </label>
                        </div>
                        <div class="mt-1 overflow-hidden rounded-xl border border-edge">
                            <WritingGroup title="Automatic updates" hint={draft.memoryFrozen ? 'Paused' : timing}>
                                {@render numberField(
                                    'promptInterval',
                                    'Update every (messages)',
                                    '0 turns off automatic updates.',
                                )}
                                {@render numberField(
                                    'promptForceWords',
                                    'Word threshold',
                                    '0 uses only the message count.',
                                )}
                                <p class="text-xs text-soft">Suggest uses the length of messages in this chat.</p>
                            </WritingGroup>
                            <WritingGroup
                                title="Summary prompt"
                                hint={builders[draft.prompt_builder] + ' · ' + draft.promptWords + ' words'}
                            >
                                <label class="block">
                                    Prompt builder
                                    <select class={field} bind:value={draft.prompt_builder}>
                                        {#each builders as builder, i (builder)}
                                            <option value={i}>{builder}</option>
                                        {/each}
                                    </select>
                                </label>
                                {#if draft.prompt_builder === 0}
                                    <label class="flex min-h-11 items-center gap-2">
                                        <input
                                            type="checkbox"
                                            class="size-4 shrink-0 accent-accent"
                                            bind:checked={draft.SkipWIAN}
                                        />
                                        Skip lore at depth and in outlets
                                    </label>
                                    {#if draft.SkipWIAN}
                                        <p class="text-xs text-soft">Author’s Note can still appear in the request.</p>
                                    {/if}
                                {:else}
                                    <p class="text-[13px] text-soft">
                                        Raw uses only the last summary and new messages. Non-blocking lets you keep
                                        chatting during automatic updates.
                                    </p>
                                {/if}
                                <div class="flex flex-wrap items-center justify-between gap-x-2">
                                    <label for="{id}-prompt">Summary prompt</label>
                                    <button
                                        type="button"
                                        class="min-h-11 text-[13px] text-accent"
                                        onclick={() => (draft.prompt = defaultPrompt)}
                                    >
                                        Restore default prompt
                                    </button>
                                </div>
                                <textarea
                                    id="{id}-prompt"
                                    class="field mt-0 block h-auto resize-y py-2 text-base sm:h-auto sm:text-sm"
                                    rows="5"
                                    bind:value={draft.prompt}
                                ></textarea>
                                {@render numberField(
                                    'promptWords',
                                    'Target words',
                                    'Replaces {{words}} in the prompt.',
                                )}
                                {@render numberField(
                                    'overrideResponseLength',
                                    'Response tokens',
                                    '0 uses the writing preset.',
                                )}
                                {@render numberField(
                                    'maxMessagesPerRequest',
                                    'Maximum messages',
                                    'Raw only. 0 removes the limit.',
                                )}
                            </WritingGroup>
                            <WritingGroup title="Prompt placement" hint={positions[draft.position] ?? 'Macro only'}>
                                <label class="block">
                                    Template
                                    <textarea
                                        class="field block h-auto resize-y py-2 text-base sm:h-auto sm:text-sm"
                                        rows="2"
                                        bind:value={draft.template}
                                    ></textarea>
                                </label>
                                <p class="text-xs text-soft">
                                    Use <code>{'{{summary}}'}</code> for the current summary.
                                </p>
                                <label class="block">
                                    Position
                                    <select class={field} bind:value={draft.position}>
                                        <option value={-1}>Macro only</option>
                                        {#each positions as position, i (position)}
                                            <option value={i}>{position}</option>
                                        {/each}
                                    </select>
                                </label>
                                {@render numberField('depth', 'Depth', 'In the chat only. 0 places it last.')}
                                <label class="block">
                                    Role
                                    <select class={field} bind:value={draft.role}>
                                        <option value={0}>System</option>
                                        <option value={1}>User</option>
                                        <option value={2}>Assistant</option>
                                    </select>
                                </label>
                                <label class="flex min-h-11 items-center gap-2">
                                    <input type="checkbox" class="size-4 accent-accent" bind:checked={draft.scan} />
                                    Scan the summary for lore
                                </label>
                            </WritingGroup>
                        </div>
                    </fieldset>
                </div>
                <div class="shrink-0 border-t border-edge px-4 py-3 sm:px-5">
                    {#if stale}
                        <p role="alert" class="mb-2">
                            Chat or settings changed. Copy your edits and reopen before saving.
                        </p>
                    {:else if error || chat.saveError}
                        <p role="alert" class="mb-2 wrap-anywhere">{chat.saveError || error}</p>
                    {/if}
                    <div class="flex items-center justify-end gap-3">
                        {#if busy === 'generate'}
                            <p role="status" class="grow">Summarizing…</p>
                            <button class="primary" type="button" onclick={() => chat.controller?.abort()}>Stop</button>
                        {:else}
                            <button class="min-h-11 px-2" type="button" disabled={!!busy} onclick={cancel}>
                                Cancel
                            </button>
                            <button class="primary" type="submit" disabled={!dirty || blocked}>
                                {busy ? 'Saving…' : chat.saveError ? 'Retry save' : 'Save changes'}
                            </button>
                        {/if}
                    </div>
                </div>
            </form>
        </Dialog.Content>
    </Dialog.Portal>
</Dialog.Root>
