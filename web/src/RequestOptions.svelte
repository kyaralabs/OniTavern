<script lang="ts">
    import {
        ADDITIONAL_PARAMETER_FIELDS,
        custom_prompt_post_processing_types as processing,
    } from '#shared/generation-parameters.js';
    import type { Connection } from './connection.svelte.ts';
    import { providers } from './providers.ts';
    import { parameterSummary } from './request-options.ts';

    let { connection }: { connection: Connection } = $props();
    const request = $derived(connection.draft.request);
    const populated = $derived(ADDITIONAL_PARAMETER_FIELDS.some((field) => request[field].trim()));
    const parser = $derived(populated && import('yaml').then((yaml) => yaml.parse));
    const fields = {
        include_body: { label: 'Add or replace body fields', example: 'top_k: 20' },
        exclude_body: { label: 'Remove body fields', example: '- frequency_penalty\n- reasoning.effort' },
        include_headers: { label: 'Request headers', example: 'X-Example: value' },
    };
</script>

<div class="space-y-2 border-t border-edge pt-3">
    <label class="block">
        Prompt post-processing
        <select class="field" bind:value={request.custom_prompt_post_processing}>
            {#if !Object.values(processing).includes(request.custom_prompt_post_processing)}
                <option value={request.custom_prompt_post_processing}>{request.custom_prompt_post_processing}</option>
            {/if}
            <option value={processing.NONE}>None</option>
            <optgroup label="Without tools">
                <option value={processing.MERGE}>Merge consecutive roles</option>
                <option value={processing.SEMI}>Alternate roles</option>
                <option value={processing.STRICT}>Alternate roles, user first</option>
                <option value={processing.SINGLE}>One user message</option>
            </optgroup>
            <optgroup label="With tools">
                <option value={processing.MERGE_TOOLS}>Merge consecutive roles · tools</option>
                <option value={processing.SEMI_TOOLS}>Alternate roles · tools</option>
                <option value={processing.STRICT_TOOLS}>User first, alternate · tools</option>
            </optgroup>
        </select>
        <span class="mt-1 block text-[13px] text-soft">Applies to all providers.</span>
    </label>
    <details>
        <summary class="cursor-pointer py-3 font-medium">Additional parameters</summary>
        <div class="space-y-3">
            <p class="text-[13px] text-soft">
                YAML for {providers[connection.draft.source]} only. Macros expand before sending. Use dotted names to
                remove nested fields. Invalid YAML is ignored.
            </p>
            {#each ADDITIONAL_PARAMETER_FIELDS as field (field)}
                <label class="block">
                    {fields[field].label}
                    <textarea
                        rows="2"
                        class="field block h-auto resize-y py-2 font-mono text-base sm:h-auto sm:text-sm"
                        placeholder={fields[field].example}
                        spellcheck="false"
                        autocomplete="off"
                        autocapitalize="off"
                        bind:value={request[field]}
                    ></textarea>
                </label>
            {/each}
            <p class="text-[13px] text-soft">
                Set streaming in Writing.
                {#if connection.draft.source === 'custom'}
                    Custom headers also apply when checking models.
                {:else}
                    The provider keeps its own credentials.
                {/if}
            </p>
        </div>
    </details>
    {#if parser}
        {#await parser then parse}
            <p role="status" class="text-[13px] text-soft">{parameterSummary(request, parse)}</p>
        {:catch}
            <p role="status">Could not check the YAML.</p>
        {/await}
    {/if}
</div>
