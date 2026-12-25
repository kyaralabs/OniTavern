<script lang="ts">
    import ChevronDown from '@lucide/svelte/icons/chevron-down';
    import { untrack } from 'svelte';
    import type { RegexScript } from '#shared/regex.ts';
    import type { ChatSession } from './chat-session.svelte.ts';
    import type { MacroContext } from './solo.ts';
    import RegexTest from './RegexTest.svelte';

    let {
        source,
        solo,
        chat,
        save,
        cancel,
        busy,
    }: {
        source: RegexScript;
        solo: MacroContext;
        chat?: ChatSession;
        save: (script: RegexScript) => void;
        cancel: () => void;
        busy: boolean;
    } = $props();

    const placements = [
        [1, 'My messages'],
        [2, 'AI replies'],
        [3, 'Slash commands'],
        [5, 'Lorebook entries'],
        [6, 'Reasoning'],
    ] as const;
    let draft = $state(untrack(() => structuredClone(source)));
    let trim = $state(untrack(() => source.trimStrings.join('\n')));
    let mode = $state(untrack(() => Number(source.markdownOnly) + Number(source.promptOnly) * 2));
    function value() {
        return {
            ...$state.snapshot(draft),
            markdownOnly: !!(mode & 1),
            promptOnly: !!(mode & 2),
            trimStrings: trim.split('\n').filter(Boolean),
            minDepth: draft.minDepth ?? null,
            maxDepth: draft.maxDepth ?? null,
        };
    }
    export function dirty() {
        return JSON.stringify(value()) !== JSON.stringify(source);
    }
</script>

<form
    class="min-w-0"
    onsubmit={(e) => {
        e.preventDefault();
        save(value());
    }}
>
    <fieldset class="grid min-w-0 gap-3 disabled:opacity-70" disabled={busy}>
        <label class="font-medium">
            Script name
            <input class="field" placeholder="Give this script a name" required bind:value={draft.scriptName} />
        </label>
        <label class="font-medium">
            Find
            <input class="field font-mono" placeholder="/pattern/gi" spellcheck="false" bind:value={draft.findRegex} />
        </label>
        <label class="font-medium">
            Replace with
            <textarea
                class="field h-auto py-2 font-mono sm:h-auto"
                rows="2"
                aria-label="Replace with"
                placeholder="Leave empty to remove matches"
                spellcheck="false"
                bind:value={draft.replaceString}
            ></textarea>
            <span class="text-[13px] font-normal text-soft">Use $0 for the full match or $1 for the first group.</span>
        </label>
        <RegexTest single scripts={[value()]} {solo} chat={chat?.messages} file={chat?.file} />
        <fieldset>
            <legend class="mb-1 font-medium">Apply to</legend>
            <div class="flex flex-wrap gap-x-4">
                {#each placements as [id, label] (id)}
                    <label class="flex min-h-9 items-center gap-2">
                        <input
                            class="size-4 shrink-0 accent-accent"
                            type="checkbox"
                            value={id}
                            bind:group={draft.placement}
                        />{label}
                    </label>
                {/each}
            </div>
        </fieldset>
        <label class="font-medium">
            Change text in
            <select class="field" bind:value={mode}>
                <option value={1}>Chat display only</option>
                <option value={2}>Prompt only</option>
                <option value={3}>Chat display and prompt</option>
                <option value={0}>Saved messages</option>
            </select>
        </label>
        {#if !draft.findRegex || !draft.placement.length}
            <p class="text-sm text-accent">This script needs a pattern and at least one target to run.</p>
        {:else if mode === 0}
            <p class="text-sm text-accent">
                This changes the original text. Turning the script off won’t undo earlier changes.
            </p>
        {:else if mode === 1 && draft.placement.includes(5)}
            <p class="text-sm text-accent">Lorebook entries only change in the prompt.</p>
        {/if}
        <details class="group rounded-xl border border-edge px-3">
            <summary class="flex min-h-11 cursor-pointer items-center justify-between font-medium">
                Macros, trimming and depth<ChevronDown size={16} class="group-open:rotate-180" />
            </summary>
            <div class="grid gap-3 pb-3">
                <label>
                    Macros in the pattern
                    <select class="field" bind:value={draft.substituteRegex}>
                        <option value={0}>Keep as written</option>
                        <option value={1}>Expand as regex</option>
                        <option value={2}>Expand as plain text</option>
                    </select>
                </label>
                <label>
                    Remove from captured groups
                    <textarea
                        class="field h-auto py-2 font-mono sm:h-auto"
                        rows="2"
                        bind:value={trim}
                        placeholder="One string per line"
                    ></textarea>
                </label>
                <div class="grid grid-cols-2 gap-3">
                    <label>
                        Min depth<input
                            type="number"
                            min="-1"
                            max="9999"
                            class="field"
                            placeholder="No limit"
                            bind:value={draft.minDepth}
                        />
                    </label>
                    <label>
                        Max depth<input
                            type="number"
                            min="0"
                            max="9999"
                            class="field"
                            placeholder="No limit"
                            bind:value={draft.maxDepth}
                        />
                    </label>
                </div>
                <p class="text-[13px] text-soft">
                    Depth 0 is the latest message. Hidden messages don’t increase the count.
                </p>
                <label class="flex min-h-10 items-center gap-2">
                    <input type="checkbox" class="size-4 accent-accent" bind:checked={draft.runOnEdit} /> Run when
                    editing messages
                </label>
            </div>
        </details>
        <div
            class="sticky -bottom-4 -mx-1 flex items-center justify-end gap-3 border-t border-edge bg-glass px-1 pt-2 pb-3 backdrop-blur-md sm:-bottom-5"
        >
            <label class="mr-auto flex min-h-11 items-center gap-2">
                <input
                    type="checkbox"
                    class="size-4 accent-accent"
                    checked={!draft.disabled}
                    onchange={() => (draft.disabled = !draft.disabled)}
                />Enabled
            </label>
            <button type="button" class="min-h-11 px-1" onclick={cancel}>Cancel</button>
            <button class="primary" disabled={!draft.scriptName.trim()}>Save script</button>
        </div>
    </fieldset>
</form>
