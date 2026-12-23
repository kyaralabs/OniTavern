<script lang="ts">
    import ArrowLeft from '@lucide/svelte/icons/arrow-left';
    import Check from '@lucide/svelte/icons/check';
    import Search from '@lucide/svelte/icons/search';
    import { VList } from 'virtua/svelte';
    import type { Connection } from './connection.svelte.ts';
    import { providers, isSource, providerDraft } from './providers.ts';

    let { connection, kind, close }: { connection: Connection; kind: 'provider' | 'model'; close: () => void } =
        $props();
    let query = $state('');
    const draft = $derived(connection.draft);
    const models = $derived(kind === 'model');
    const current = $derived(models ? draft.model : draft.source);
    const records = $derived(new Map(connection.choices.models.map((model) => [model.id, model])));
    const results = $derived.by(() => {
        const options = models
            ? connection.choices.choices
            : Object.entries(providers).map(([id, text]) => ({ id, text, group: '' }));
        const term = query.trim().toLowerCase();
        return options.filter(({ id, text, group }) => (id + ' ' + text + ' ' + group).toLowerCase().includes(term));
    });
    function choose(id: string) {
        if (models) draft.model = id;
        else if (isSource(id) && id !== draft.source) {
            if (
                connection.settings &&
                (connection.approved ||
                    JSON.stringify(draft) !== JSON.stringify(providerDraft(connection.settings, draft.source))) &&
                !confirm('Discard unsaved connection changes and switch provider?')
            )
                return;
            connection.reset(id);
        }
        close();
    }
</script>

<div class="flex h-full flex-col gap-2">
    <button class="chat-option text-soft" onclick={close}><ArrowLeft size={16} /> Connection</button>
    <label class="relative">
        <Search class="absolute left-3 top-1/2 -translate-y-1/2 text-soft" size={16} />
        <input
            type="search"
            class="field mt-0 pl-10"
            placeholder={models ? 'Find a model' : 'Find a provider'}
            aria-label={models ? 'Find a model' : 'Find a provider'}
            bind:value={query}
        />
    </label>
    {#if models && ['openrouter', 'electronhub', 'chutes', 'nanogpt', 'aimlapi'].includes(draft.source)}
        <div class="flex flex-wrap items-center justify-between gap-2 text-sm">
            <select class="field mt-0 w-auto" aria-label="Sort models" bind:value={draft.sort}>
                <option value="alphabetically">Name</option>
                <option value="context_length">Context size</option>
                {#if draft.source !== 'aimlapi'}
                    <option value="pricing.prompt">Input price</option>
                    <option value="pricing.completion">Output price</option>
                {/if}
            </select>
            <label class="flex min-h-10 items-center gap-2">
                <input type="checkbox" bind:checked={draft.group} />By vendor
            </label>
        </div>
    {/if}
    {#if !results.length}
        <p role="status" class="p-3 text-soft">No matches.</p>
    {:else}
        {#key query}
            <VList data={results} class="min-h-0 flex-1 overscroll-contain">
                {#snippet children(option, index)}
                    {const model = $derived(models ? records.get(option.id) : undefined)}
                    {const context = $derived(
                        model?.context_length ?? model?.info?.contextLength ?? model?.tokens ?? model?.context_window,
                    )}
                    {const price = $derived(Number(model?.pricing?.prompt ?? model?.pricing?.input))}
                    {#if option.group && option.group !== results[index - 1]?.group}
                        <p class="px-2 pt-3 pb-1 text-xs font-medium text-accent">{option.group}</p>
                    {/if}
                    <button
                        class={['chat-option py-2 text-left', option.id === current && 'bg-accent/10']}
                        aria-current={option.id === current}
                        onclick={() => choose(option.id)}
                    >
                        <span class="min-w-0 flex-1">
                            {option.text}
                            {#if models && model && option.id !== option.text}
                                <span class="block text-xs text-soft">{option.id}</span>
                            {/if}
                            {#if context || Number.isFinite(price)}
                                <span class="block text-xs text-soft">
                                    {context ? context.toLocaleString('en') + ' tokens ' : ''}{Number.isFinite(price)
                                        ? '$' +
                                          (draft.source === 'openrouter' ? price * 1e6 : price).toLocaleString('en') +
                                          ' / 1M input'
                                        : ''}
                                </span>
                            {/if}
                        </span>
                        {#if option.id === current}<Check size={17} class="shrink-0 text-accent" />{/if}
                    </button>
                {/snippet}
            </VList>
        {/key}
    {/if}
</div>
