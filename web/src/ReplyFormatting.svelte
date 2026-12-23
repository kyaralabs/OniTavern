<script lang="ts">
    import ChevronRight from '@lucide/svelte/icons/chevron-right';
    import type { Connection } from './connection.svelte.ts';
    import WritingGroup from './WritingGroup.svelte';

    let { connection, openTemplates }: { connection: Connection; openTemplates: () => void } = $props();
    const formatting = $derived(connection.draft.formatting);
    const reasoning = $derived(formatting.reasoning);
    const cleanup = [
        ['trim_spaces', 'Trim spaces'],
        ['collapse_newlines', 'Collapse consecutive newlines'],
        ['trim_sentences', 'Trim incomplete sentences'],
    ] as const;
    const options = [
        ['auto_parse', 'Parse reasoning between the prefix and suffix'],
        ['auto_expand', 'Expand reasoning automatically'],
        ['show_hidden', 'Show time spent on hidden reasoning'],
        ['add_to_prompts', 'Include previous reasoning in prompts'],
    ] as const;
    const markers = [
        ['prefix', 'Prefix'],
        ['suffix', 'Suffix'],
        ['separator', 'Separator'],
    ] as const;
</script>

<WritingGroup title="Reply formatting" hint="Trimming, Markdown and prefix">
    {#each cleanup as [key, label] (key)}
        <label class="flex min-h-11 items-center gap-2">
            <input type="checkbox" class="accent-accent" bind:checked={formatting[key]} />{label}
        </label>
    {/each}
    <label class="block">
        Keep as plain text in Markdown
        <input
            type="text"
            class="field text-base sm:text-sm"
            spellcheck="false"
            bind:value={formatting.markdown_escape_strings}
        />
        <span class="mt-1 block text-[13px] text-soft">Separate strings with commas and no spaces.</span>
    </label>
    <label class="mt-3 block">
        Start reply with
        <textarea
            rows="2"
            class="field block h-auto resize-y py-2 text-base sm:h-auto sm:text-sm"
            bind:value={formatting.user_prompt_bias}
        ></textarea>
    </label>
    <label class="flex min-h-11 items-center gap-2">
        <input type="checkbox" class="accent-accent" bind:checked={formatting.show_user_prompt_bias} />
        Show reply prefix in chat
    </label>
</WritingGroup>
<WritingGroup title="Stop strings" hint="Words that end a reply">
    <label class="block">
        <textarea
            aria-label="Stop strings"
            rows="2"
            class="field mt-0 block h-auto resize-y py-2 font-mono text-base sm:h-auto sm:text-sm"
            placeholder='["END", "Stop here"]'
            spellcheck="false"
            autocapitalize="off"
            bind:value={formatting.custom_stopping_strings}
        ></textarea>
        <span class="mt-1 block text-[13px] text-soft">Enter a JSON array of strings or leave blank.</span>
    </label>
    <label class="flex min-h-11 items-center gap-2">
        <input type="checkbox" class="accent-accent" bind:checked={formatting.custom_stopping_strings_macro} />
        Expand macros in stop strings
    </label>
</WritingGroup>
<WritingGroup title="Reasoning" hint="Templates, display and history">
    <button
        type="button"
        class="my-2 flex min-h-11 w-full items-center gap-2 rounded-xl border border-edge px-3 py-2 text-left hover:bg-ink/5"
        onclick={openTemplates}
    >
        <span class="grow">Reasoning templates</span>
        <span class="min-w-0 text-soft wrap-anywhere">{reasoning.name || 'Custom'}</span>
        <ChevronRight class="shrink-0 text-soft" size={17} />
    </button>
    <div class="grid grid-cols-3 gap-2">
        {#each markers as [key, label] (key)}
            <label>
                {label}
                <textarea
                    rows="2"
                    class="field block h-auto resize-y py-2 font-mono text-base sm:h-auto sm:text-sm"
                    spellcheck="false"
                    autocapitalize="off"
                    bind:value={reasoning[key]}
                ></textarea>
            </label>
        {/each}
    </div>
    {#each options as [key, label] (key)}
        <label class="flex min-h-11 items-center gap-2">
            <input type="checkbox" class="accent-accent" bind:checked={reasoning[key]} />{label}
        </label>
    {/each}
    <label class="flex min-h-11 items-center gap-2">
        <span class="grow">Maximum reasoning blocks</span>
        <input type="number" class="field mt-0 w-24" min="0" max="999" step="1" bind:value={reasoning.max_additions} />
    </label>
</WritingGroup>
