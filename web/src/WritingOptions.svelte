<script lang="ts">
    import { character_names_behavior as names } from '#shared/chat-completion-history.js';
    import { continue_postfix_types as postfix } from '#shared/generation-parameters.js';
    import type { Connection } from './connection.svelte.ts';
    import { type writingControls, writingRanges } from './writing-options.ts';
    import WritingGroup from './WritingGroup.svelte';

    let { connection, controls }: { connection: Connection; controls: ReturnType<typeof writingControls> } = $props();
    const draft = $derived(connection.draft);
    const options = $derived(draft.writing);
    const context = $derived(controls.context);
    const reasoning = $derived(['deepseek', 'moonshot', 'zai'].includes(draft.source));
    const sampling = $derived(
        [
            controls.temperature && 'Top P',
            controls.topK && 'Top K',
            (controls.penalties || controls.repetition) && 'Penalties',
            controls.seed && 'Seed',
        ]
            .filter(Boolean)
            .join(' · '),
    );
    const model = $derived(
        [
            controls.search && 'Search',
            controls.tools && 'Tools',
            controls.media && 'Media',
            (controls.thoughts || controls.effort) && 'Reasoning',
            controls.verbosity && 'Verbosity',
        ]
            .filter(Boolean)
            .join(' · '),
    );
</script>

{#snippet amount(key: keyof typeof writingRanges, hint = '')}
    {const [label, min, max, step] = $derived(writingRanges[key])}
    <label class="flex min-h-11 items-center gap-2">
        <span class="grow">
            {label}
            {#if hint}<span class="block text-xs text-soft">{hint}</span>{/if}
        </span>
        <input
            type="number"
            class="field mt-0 w-32 text-base sm:text-sm"
            {min}
            max={key === 'openai_max_context' ? (context ?? max) : max}
            {step}
            bind:value={options[key]}
        />
    </label>
{/snippet}

<WritingGroup title="Context and replies" hint={controls.swipes ? 'Context size and swipes' : 'Context size in tokens'}>
    {@render amount('openai_max_context', context ? `Up to ${context.toLocaleString('en')} tokens` : 'Tokens')}
    {#if context && options.openai_max_context > context}
        <p class="text-[13px] text-soft">This model will use the lower limit. Your saved size stays unchanged.</p>
    {/if}
    {#if controls.unlock}
        <label class="flex min-h-11 items-center gap-2">
            <input type="checkbox" class="accent-accent" bind:checked={options.max_context_unlocked} />
            Unlock context size
        </label>
    {/if}
    {#if controls.swipes}
        {@render amount('n')}
    {/if}
    {#if draft.source === 'openrouter'}
        <label class="block">
            Middle-out
            <select class="field text-base sm:text-sm" bind:value={options.openrouter_middleout}>
                <option value="auto">Auto</option>
                <option value="on">Allow</option>
                <option value="off">Forbid</option>
            </select>
        </label>
        <p class="text-[13px] text-soft">OpenRouter can shorten long prompts by dropping messages from the middle.</p>
    {/if}
    {#if controls.cost}
        <p class="flex flex-wrap justify-between gap-1 text-[13px] text-soft">
            Estimated maximum prompt cost <span class="tabular-nums">{controls.cost}</span>
        </p>
    {/if}
</WritingGroup>

{#if sampling}
    <WritingGroup title="Sampling" hint={sampling}>
        {#if controls.penalties}
            {@render amount('freq_pen_openai')}
            {@render amount('pres_pen_openai')}
        {/if}
        {#if controls.repetition}
            {@render amount('repetition_penalty_openai')}
        {/if}
        {#if controls.temperature}
            {@render amount('top_p_openai')}
        {/if}
        {#if controls.topK}
            {@render amount('top_k_openai')}
        {/if}
        {#if controls.minP}
            {@render amount('min_p_openai')}
        {/if}
        {#if controls.topA}
            {@render amount('top_a_openai')}
        {/if}
        {#if controls.seed}
            {@render amount('seed', 'Use −1 for random')}
        {/if}
    </WritingGroup>
{/if}

{#if model}
    <WritingGroup title="Model options" hint={model}>
        {#if controls.search}
            <label class="flex min-h-11 items-center gap-2">
                <input type="checkbox" class="accent-accent" bind:checked={options.enable_web_search} />
                Allow web search
            </label>
        {/if}
        {#if controls.tools}
            <label class="flex min-h-11 items-center gap-2">
                <input type="checkbox" class="accent-accent" bind:checked={options.function_calling} />
                Allow tool calls
            </label>
            {#if options.function_calling}
                {@render amount('tool_call_recurse_limit')}
            {/if}
            {#if options.function_calling && options.show_thoughts && ['custom', 'openrouter'].includes(draft.source)}
                <label class="block">
                    Reasoning to send with tool results
                    <select class="field text-base sm:text-sm" bind:value={options.tool_reasoning_mode}>
                        <option value="disabled">None</option>
                        <option value="active_chain">Only for the current tool calls</option>
                        <option value="since_last_user">Everything since your last message</option>
                    </select>
                </label>
            {/if}
        {/if}
        {#if controls.media}
            <label class="flex min-h-11 items-center gap-2">
                <input type="checkbox" class="accent-accent" bind:checked={options.media_inlining} />
                Include media in the prompt
            </label>
        {/if}
        {#if controls.quality && options.media_inlining}
            <label class="block">
                Inline image quality
                <select class="field text-base sm:text-sm" bind:value={options.inline_image_quality}>
                    <option value="auto">Auto</option>
                    <option value="low">Low</option>
                    <option value="high">High</option>
                </select>
            </label>
        {/if}
        {#if controls.thoughts}
            <label class="flex min-h-11 items-center gap-2">
                <input type="checkbox" class="accent-accent" bind:checked={options.show_thoughts} />
                {reasoning ? 'Enable reasoning' : 'Show reasoning'}
            </label>
        {/if}
        {#if controls.effort}
            <label class="block">
                Reasoning effort
                <select class="field text-base sm:text-sm" bind:value={options.reasoning_effort}>
                    <option value="auto">Auto</option>
                    <option value="min">Minimum</option>
                    <option value="low">Low</option>
                    <option value="medium">Medium</option>
                    <option value="high">High</option>
                    <option value="max">Maximum</option>
                </select>
            </label>
        {/if}
        {#if controls.verbosity}
            <label class="block">
                Verbosity
                <select class="field text-base sm:text-sm" bind:value={options.verbosity}>
                    <option value="auto">Auto</option>
                    <option value="low">Low</option>
                    <option value="medium">Medium</option>
                    <option value="high">High</option>
                </select>
            </label>
        {/if}
    </WritingGroup>
{/if}

<WritingGroup title="Message formatting" hint="Names, system text and prefills">
    <label class="block">
        Character names
        <select class="field text-base sm:text-sm" bind:value={options.names_behavior}>
            <option value={names.NONE}>None</option>
            <option value={names.DEFAULT}>Groups and past personas</option>
            <option value={names.COMPLETION}>In the name field</option>
            <option value={names.CONTENT}>In message content</option>
        </select>
    </label>
    {#if controls.system}
        <label class="flex min-h-11 items-center gap-2">
            <input type="checkbox" class="accent-accent" bind:checked={options.use_sysprompt} />
            Use system prompt
        </label>
    {/if}
    <label class="flex min-h-11 items-center gap-2">
        <input type="checkbox" class="accent-accent" bind:checked={options.squash_system_messages} />
        Merge consecutive system messages
    </label>
    <label class="block">
        Continue postfix
        <select class="field text-base sm:text-sm" bind:value={options.continue_postfix}>
            <option value={postfix.NONE}>None</option>
            <option value={postfix.SPACE}>Space</option>
            <option value={postfix.NEWLINE}>New line</option>
            <option value={postfix.DOUBLE_NEWLINE}>Two new lines</option>
        </select>
    </label>
    <label class="flex min-h-11 items-center gap-2">
        <input type="checkbox" class="accent-accent" bind:checked={options.continue_prefill} />
        Prefill with the last reply on Continue
    </label>
    {#if controls.prefill}
        <label class="block">
            Assistant prefill
            <textarea
                class="field block h-auto resize-y py-2 text-base sm:h-auto sm:text-sm"
                rows="2"
                bind:value={options.assistant_prefill}
            ></textarea>
        </label>
        <label class="block">
            Impersonation prefill
            <textarea
                class="field block h-auto resize-y py-2 text-base sm:h-auto sm:text-sm"
                rows="2"
                bind:value={options.assistant_impersonation}
            ></textarea>
        </label>
    {/if}
</WritingGroup>
