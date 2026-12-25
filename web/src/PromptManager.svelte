<script lang="ts">
    import ArrowLeft from '@lucide/svelte/icons/arrow-left';
    import ArrowDown from '@lucide/svelte/icons/arrow-down';
    import ArrowUp from '@lucide/svelte/icons/arrow-up';
    import Plus from '@lucide/svelte/icons/plus';
    import ScanText from '@lucide/svelte/icons/scan-text';
    import { onDestroy, onMount, tick, untrack } from 'svelte';
    import type { PromptDefinition } from '#shared/chat-completion-prompts.ts';
    import { promptManagerDefaultPromptOrder } from '#shared/prompt-defaults.ts';
    import type { Connection } from './connection.svelte.ts';
    import { newIntegrity as newId } from './chat.ts';
    import { downloadFile } from './download.ts';
    import PromptEditor from './PromptEditor.svelte';
    import type { PromptInspection } from './prompt-inspection.ts';
    import {
        builtIn,
        defaults,
        exportPrompts,
        importPrompts,
        promptDraft,
        withPrompts,
        type PromptWork,
    } from './prompt-manager.ts';

    let { connection, close }: { connection: Connection; close: () => void } = $props();
    let draft = $state(untrack(() => connection.promptDraft?.draft ?? promptDraft(connection.settings ?? {})));
    const baseline = $derived(promptDraft(connection.settings ?? {}));
    const signature = $derived(JSON.stringify(draft));
    const dirty = $derived(signature !== JSON.stringify(baseline));
    let editing = $state.raw<PromptWork['editing']>(untrack(() => connection.promptDraft?.editing));
    const buttons: HTMLButtonElement[] = [];
    let inspection = $state.raw<PromptInspection>();
    let error = $state('');
    let working = $state(false);
    let status = $state('');
    let back = $state<HTMLButtonElement>();
    let input = $state<HTMLInputElement>();
    const controller = new AbortController();
    const busy = $derived(working || !!connection.pending || connection.inspecting);
    const byId = $derived(new Map(draft.prompts.map((prompt) => [prompt.identifier, prompt])));
    const unused = $derived(
        draft.prompts.filter((prompt) => !draft.order.some((entry) => entry.identifier === prompt.identifier)),
    );

    // A docked drawer can be closed at any time. Keep unsaved work available on return.
    $effect(() => {
        connection.promptDraft = dirty ? { draft, editing } : undefined;
    });
    $effect(() => {
        void signature;
        void connection.inspectPrompt;
        inspection = undefined;
        status = error = '';
    });
    onMount(() => {
        back?.focus();
        connection.renderPrompts = async (refresh) => {
            if (connection.promptDraft) return;
            draft = promptDraft(connection.settings ?? {});
            await tick();
            if (refresh) await inspect();
        };
        return () => {
            connection.renderPrompts = undefined;
        };
    });
    onDestroy(() => controller.abort());

    function leave() {
        if (dirty && !confirm('Discard unsaved prompt changes?')) return;
        connection.promptDraft = undefined;
        close();
    }

    function edit(prompt?: PromptDefinition) {
        if (!prompt) {
            const identifier = newId();
            draft.prompts.push({
                identifier,
                name: 'New prompt',
                role: 'system',
                content: '',
                marker: false,
                system_prompt: false,
            });
            draft.order.push({ identifier, enabled: true });
        }
        editing = {
            index: prompt ? draft.prompts.indexOf(prompt) : draft.prompts.length - 1,
            before: $state.snapshot(prompt),
        };
    }

    async function finish(keep: boolean) {
        if (!editing) return;
        const { index, before } = editing;
        if (!keep) {
            if (before) draft.prompts[index] = before;
            else {
                draft.prompts.pop();
                draft.order.pop();
            }
        }
        editing = undefined;
        await tick();
        const prompt = draft.prompts[index];
        const row = draft.order.findIndex((entry) => entry.identifier === prompt?.identifier);
        (buttons[row] ?? back)?.focus();
    }

    function move(index: number, direction: number) {
        const [item] = draft.order.splice(index, 1);
        draft.order.splice(index + direction, 0, item);
    }

    function remove(item: PromptDefinition) {
        if (builtIn(item) || !confirm('Delete “' + item.name + '” from your prompts?')) return;
        draft.prompts.splice(draft.prompts.indexOf(item), 1);
    }

    async function inspect() {
        const run = connection.inspectPrompt;
        if (!run || busy || connection.generating || connection.testing) return;
        connection.inspecting = true;
        inspection = undefined;
        error = '';
        try {
            const result = await run(withPrompts(connection.settings ?? {}, $state.snapshot(draft)), controller.signal);
            if (run === connection.inspectPrompt) inspection = result;
        } catch (reason) {
            if (run === connection.inspectPrompt)
                error = reason instanceof Error ? reason.message : 'Could not build this prompt.';
        } finally {
            connection.inspecting = false;
        }
    }

    async function save() {
        if (busy || !dirty || connection.stale) return;
        error = '';
        if (await connection.savePrompts(withPrompts(connection.settings ?? {}, $state.snapshot(draft)))) {
            status = 'Prompts saved.';
        } else error = connection.error || 'Could not save your prompts. Try again.';
    }

    async function read() {
        const file = input?.files?.[0];
        if (!input || !file) return;
        working = true;
        input.value = '';
        error = '';
        try {
            const result = importPrompts($state.snapshot(draft), JSON.parse(await file.text()));
            if (
                !controller.signal.aborted &&
                confirm('Merge matching prompts and use the order from this file? Save prompts to apply the changes.')
            )
                draft = result;
        } catch {
            error = 'Could not import this file. Choose a Prompt Manager export with a valid order.';
        } finally {
            working = false;
        }
    }

    function download(listed: boolean) {
        const data = exportPrompts(draft, listed);
        downloadFile(
            listed ? 'chat-prompts.json' : 'st-prompts.json',
            new Blob([JSON.stringify(data, null, 4)], { type: 'application/json' }),
        );
    }
</script>

{#if editing}
    <PromptEditor bind:prompt={draft.prompts[editing.index]} {inspection} {finish} />
{:else}
    <button class="chat-option text-soft" bind:this={back} onclick={leave} disabled={busy}>
        <ArrowLeft size={16} /> Writing
    </button>
    <fieldset class="min-w-0 space-y-3" disabled={busy}>
        <div class="flex items-center justify-between gap-1">
            <h3 class="font-semibold">Prompt Manager</h3>
            <button class="chat-option w-auto gap-1 text-sm text-accent" onclick={() => edit()}>
                <Plus size={16} /> Add prompt
            </button>
        </div>
        <div class="rounded-xl border border-edge px-3 py-1">
            {#if connection.inspectPrompt}
                <button
                    class="chat-option gap-2 px-0 text-accent"
                    disabled={connection.generating || connection.testing}
                    onclick={inspect}
                >
                    <ScanText size={17} />{connection.inspecting ? 'Inspecting…' : 'Inspect prompt'}
                </button>
            {:else}
                <p class="py-2 text-sm text-soft">Open a chat to inspect its prompt.</p>
            {/if}
            {#if inspection}
                <p role="status" class="pb-2 text-sm wrap-anywhere">
                    <span class="font-semibold tabular-nums">{inspection.total} tokens</span> · {inspection.speaker}
                </p>
                <p class="pb-2 text-xs text-soft">
                    Estimate for this chat before sending. Select a prompt to see its text.
                </p>
            {/if}
            <details class="border-t border-edge">
                <summary class="cursor-pointer py-3">Primary prompts</summary>
                {#each ['main', 'nsfw', 'jailbreak'] as id (id)}
                    <button class="chat-option" onclick={() => edit(byId.get(id))}>
                        {defaults.get(id)?.name}
                    </button>
                {/each}
            </details>
        </div>
        <div>
            <h4 class="pb-2 text-xs font-medium text-soft">Prompt order</h4>
            {#each draft.order as item, i (item)}
                {const id = $derived(item.identifier)}
                {const prompt = $derived(byId.get(id))}
                {const name = $derived(prompt?.name || id)}
                <div class="flex min-h-12 items-center border-t border-edge">
                    <label class="flex min-h-11 w-8 shrink-0 items-center">
                        <input
                            type="checkbox"
                            class="size-4 accent-accent"
                            aria-label={'Enable ' + name}
                            bind:checked={item.enabled}
                        />
                    </label>
                    {#if prompt}
                        {const inHistory = $derived(
                            prompt.injection_position === 1 && inspection?.counts[id] === undefined,
                        )}
                        <button
                            class={[
                                'min-h-11 min-w-0 grow py-1.5 pr-1 text-left text-sm wrap-anywhere hover:text-accent',
                                !item.enabled && 'text-soft',
                            ]}
                            aria-label={
                                (['dialogueExamples', 'chatHistory'].includes(id) ? 'Inspect ' : 'Edit ') + name
                            }
                            bind:this={buttons[i]}
                            onclick={() => edit(prompt)}
                        >
                            {name}
                            <span class="block text-xs text-soft">
                                {inspection && !inHistory ? (inspection.counts[id] ?? 0) + ' · ' : ''}
                                {inspection?.overridden.includes(id)
                                    ? 'Card override'
                                    : inHistory
                                      ? 'Depth ' + (prompt.injection_depth ?? 4)
                                      : prompt.marker
                                        ? 'Marker'
                                        : (prompt.role ?? 'system')}
                            </span>
                        </button>
                    {:else}
                        <span class="min-w-0 grow text-sm wrap-anywhere">Missing · {id}</span>
                    {/if}
                    <button
                        class="drawer-action shrink-0 disabled:opacity-30"
                        aria-label={'Move ' + name + ' up'}
                        disabled={!i}
                        onclick={() => move(i, -1)}
                    >
                        <ArrowUp size={16} />
                    </button>
                    <button
                        class="drawer-action shrink-0 disabled:opacity-30"
                        aria-label={'Move ' + name + ' down'}
                        disabled={i === draft.order.length - 1}
                        onclick={() => move(i, 1)}
                    >
                        <ArrowDown size={16} />
                    </button>
                </div>
                {#if !prompt || !builtIn(prompt)}
                    <button
                        class="mb-1 min-h-8 pl-8 text-xs text-soft hover:text-accent"
                        aria-label={'Remove ' + name + ' from order'}
                        onclick={() => draft.order.splice(i, 1)}
                    >
                        Remove from order
                    </button>
                {/if}
            {/each}
        </div>
        {#if unused.length}
            <details class="border-t border-edge">
                <summary class="cursor-pointer py-3">Outside the order · {unused.length}</summary>
                {#if
                    unused.some((item) => item.marker && !['dialogueExamples', 'chatHistory'].includes(item.identifier))
                }
                    <p class="pb-2 text-xs text-soft">
                        Card, persona and World Info markers can still supply text at their default position. Add them
                        to the order and leave them unchecked to exclude them.
                    </p>
                {/if}
                {#each unused as prompt (prompt)}
                    <div class="flex flex-wrap items-center border-t border-edge py-1">
                        <button class="chat-option w-full" onclick={() => edit(prompt)}>
                            {prompt.name || prompt.identifier}
                        </button>
                        <button
                            class="chat-option w-auto text-accent"
                            onclick={() => draft.order.push({ identifier: prompt.identifier, enabled: false })}
                        >
                            Add to order
                        </button>
                        {#if !builtIn(prompt)}
                            <button class="chat-option w-auto text-soft" onclick={() => remove(prompt)}>Delete</button>
                        {/if}
                    </div>
                {/each}
            </details>
        {/if}
        <details class="border-t border-edge">
            <summary class="cursor-pointer py-3">Card overrides and history</summary>
            <label class="flex min-h-11 items-center gap-2">
                <input class="accent-accent" type="checkbox" bind:checked={draft.preferences.prefer_character_prompt} />
                Prefer the card’s main prompt
            </label>
            <label class="flex min-h-11 items-center gap-2">
                <input
                    class="accent-accent"
                    type="checkbox"
                    bind:checked={draft.preferences.prefer_character_jailbreak}
                />
                Prefer the card’s post-history instructions
            </label>
            <label class="my-3 block">
                Chat examples
                <select class="field" bind:value={draft.preferences.examples}>
                    <option value="fit">Use while they fit</option>
                    <option value="keep">Always keep</option>
                    <option value="drop">Leave out</option>
                </select>
            </label>
            <label class="flex min-h-11 items-center gap-2">
                <input class="accent-accent" type="checkbox" bind:checked={draft.preferences.disable_group_trimming} />
                Keep other speakers’ lines in group replies
            </label>
        </details>
        <details class="border-t border-edge">
            <summary class="cursor-pointer py-3">Import, export and reset</summary>
            <p class="text-xs text-soft">
                Exports include custom prompts and their order. Save a writing preset to include edited built-in
                prompts.
            </p>
            <input type="file" accept=".json,application/json" hidden bind:this={input} onchange={read} />
            <button class="chat-option" onclick={() => input?.click()}>Import prompts</button>
            <button class="chat-option" onclick={() => download(false)}>Export all custom prompts</button>
            <button class="chat-option" onclick={() => download(true)}>Export listed prompts</button>
            <button
                class="chat-option"
                onclick={() => {
                    if (
                        confirm('Restore the default order? Your custom prompts will stay available outside the order.')
                    )
                        draft.order = structuredClone(promptManagerDefaultPromptOrder);
                }}
            >
                Reset order
            </button>
        </details>
    </fieldset>
    {#if connection.stale || error || status || dirty}
        <div class="sticky bottom-0 space-y-2 border-t border-edge bg-glass py-2 backdrop-blur-md">
            {#if connection.stale}
                <p role="alert">Settings changed in another tab. Copy your edits and reload before saving.</p>
            {:else if error}
                <p role="alert">{error}</p>
            {:else if status}
                <p role="status" class="text-accent">{status}</p>
            {/if}
            {#if dirty}
                <div class="flex gap-2">
                    <button
                        class="chat-option w-auto text-soft"
                        disabled={busy}
                        onclick={() => {
                            draft = structuredClone(baseline);
                        }}
                    >
                        Discard
                    </button>
                    <button
                        class="primary grow"
                        disabled={busy || connection.generating || connection.stale}
                        onclick={save}
                    >
                        Save prompts
                    </button>
                </div>
            {/if}
        </div>
    {/if}
{/if}
