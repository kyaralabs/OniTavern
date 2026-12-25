<script lang="ts">
    import ChevronDown from '@lucide/svelte/icons/chevron-down';
    import type { RegexScript } from '#shared/regex.js';
    import type { ChatRows } from './chat.ts';
    import { withDisplayMacros } from './chat-macros.ts';
    import type { MacroContext } from './solo.ts';
    import { testRegex } from './regex-test.ts';
    import CommandText from './CommandText.svelte';

    let {
        scripts,
        scopes,
        solo,
        chat = [],
        file = '',
        single = false,
    }: {
        scripts: RegexScript[];
        scopes?: { name: string; allowed: boolean }[];
        solo: MacroContext;
        chat?: ChatRows;
        file?: string;
        single?: boolean;
    } = $props();

    let open = $state(false);
    let input = $state('');
    let highlight = $state(false);
    let markdown = $state(false);
    // Imported copies in different scopes can have the same script ID.
    let enabled = $derived(
        scripts.flatMap((script, i) => (!script.disabled && (scopes?.[i].allowed ?? true) ? [i] : [])),
    );
    const selected = $derived(single ? scripts : scripts.filter((_, i) => enabled.includes(i)));
    const request = $derived({ selected, input, solo, chat, file });
    let last = $state.raw<{ request: typeof request; result: ReturnType<typeof testRegex> }>();
    const result = $derived(
        single ? (open && input ? run() : undefined) : last?.request === request ? last.result : undefined,
    );
    const colors = {
        text: '',
        match: 'bg-red-500/25 line-through',
        added: 'bg-emerald-500/25',
        kept: 'bg-amber-400/25',
    };

    function run() {
        return withDisplayMacros(solo, chat, file, () => testRegex(selected, input));
    }
</script>

{#snippet counts(stats: { captured: number; added: number; removed: number })}
    <span class="text-xs text-soft tabular-nums">
        {stats.captured} captured · +{stats.added} added · −{stats.removed} removed
    </span>
{/snippet}

<details class="group/test min-w-0 rounded-xl border border-edge" bind:open>
    <summary class="flex min-h-11 cursor-pointer items-center justify-between gap-2 px-3 font-medium">
        {single ? 'Test script' : 'Regex debugger'}
        <ChevronDown size={16} class="group-open/test:rotate-180" />
    </summary>
    {#if open}
        <div class="grid min-w-0 gap-3 px-3 pb-3 text-sm wrap-anywhere">
            {#if !single}
                <p class="text-xs text-soft">
                    Test the selected scripts in order, ignoring placement and depth. These choices only affect this
                    test.
                </p>
                <div class="max-h-[26dvh] overflow-y-auto">
                    {#each scripts as script, i (i)}
                        {const scope = $derived(scopes?.[i])}
                        <label class="chat-option cursor-pointer">
                            <input type="checkbox" class="accent-accent" value={i} bind:group={enabled} />
                            <span class="min-w-0 grow">
                                <span class="flex flex-wrap justify-between gap-x-2">
                                    {script.scriptName}
                                    <span class="text-xs text-soft">
                                        {scope?.name ?? ''}{script.disabled ? ' · Disabled' : ''}{scope &&
                                        !scope.allowed
                                            ? ' · Not allowed'
                                            : ''}
                                    </span>
                                </span>
                                <code class="block truncate text-xs text-soft">{script.findRegex}</code>
                            </span>
                        </label>
                    {:else}
                        <p class="text-soft">No scripts to test.</p>
                    {/each}
                </div>
            {/if}
            <label>
                Test input
                <textarea
                    class="field block h-auto resize-y py-2 font-mono text-base sm:h-auto sm:text-sm"
                    rows="3"
                    bind:value={input}
                ></textarea>
            </label>
            {#if !single}
                <button
                    type="button"
                    class="primary justify-self-start"
                    disabled={!input || !selected.length}
                    onclick={() => (last = { request, result: run() })}
                >
                    Run test
                </button>
            {/if}
            {#if result}
                <div class="flex flex-wrap items-center justify-between gap-x-3">
                    <strong class="font-medium">Final output</strong>
                    <label class="flex min-h-10 items-center gap-2">
                        <input type="checkbox" class="accent-accent" bind:checked={markdown} />Render as message
                    </label>
                </div>
                <div class="max-h-[36dvh] min-h-11 resize-y overflow-auto rounded-lg bg-ink/4 p-3">
                    <CommandText text={result.output} html={markdown} />
                </div>
                {@render counts(result.total)}
                <div>
                    <label class="flex min-h-11 items-center gap-2">
                        <input type="checkbox" class="accent-accent" bind:checked={highlight} />Highlight changes
                    </label>
                    {#each result.steps as step, i (i)}
                        {#if step.error}
                            <p role="alert" class="text-red-300">{single ? '' : step.name + ' · '}{step.error}</p>
                        {:else if !single || highlight}
                            <div class="border-t border-edge py-2">
                                {#if !single}
                                    <div class="flex flex-wrap justify-between gap-x-2">
                                        <span>{i + 1}. {step.name}</span>
                                        {@render counts(step)}
                                    </div>
                                {/if}
                                <div class="max-h-[32dvh] resize-y overflow-auto py-1 font-mono whitespace-pre-wrap">
                                    {#if highlight}
                                        {#each step.parts as part, j (j)}
                                            <span class={colors[part.kind]}>{part.text}</span>
                                        {/each}
                                    {:else}
                                        {step.output}
                                    {/if}
                                </div>
                            </div>
                        {/if}
                    {/each}
                </div>
            {/if}
        </div>
    {/if}
</details>
