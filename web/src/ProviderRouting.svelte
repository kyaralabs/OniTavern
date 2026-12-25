<script lang="ts">
    import ArrowDown from '@lucide/svelte/icons/arrow-down';
    import ArrowUp from '@lucide/svelte/icons/arrow-up';
    import X from '@lucide/svelte/icons/x';
    import { onDestroy } from 'svelte';
    import { NANOGPT_PROVIDERS, OPENROUTER_PROVIDERS } from '#shared/model-providers.ts';
    import { api } from './api.ts';
    import type { Connection } from './connection.svelte.ts';

    let { connection }: { connection: Connection } = $props();
    const draft = $derived(connection.draft);
    const options = $derived(draft.options);
    const router = $derived(draft.source === 'openrouter');
    const order = $derived(options.openrouter_providers);
    const nano = new Map(NANOGPT_PROVIDERS.map(([id, label]) => [id, label]));
    const formats = ['int4', 'int8', 'fp4', 'fp6', 'fp8', 'fp16', 'bf16', 'fp32', 'unknown'];
    const quantizations = $derived([...new Set([...formats, ...options.openrouter_quantizations])]);
    let checking = $state.raw<AbortController>();
    let result = $state.raw<{ source: string; model: string; available?: Set<string>; message: string }>();
    const checked = $derived(result?.source === draft.source && result.model === draft.model ? result : undefined);
    const available = $derived(checked?.available);
    const choices = $derived.by(() => {
        const ids = router
            ? [...(available ?? OPENROUTER_PROVIDERS)].filter((id) => !order.includes(id))
            : [...new Set([options.nanogpt_provider, ...(available ?? nano.keys())])].filter(Boolean);
        return ids
            .map((id) => ({ id, label: router ? id : (nano.get(id) ?? id) }))
            .sort((a, b) => a.label.localeCompare(b.label));
    });

    // Lookups narrow the choices for this model. Never clear a saved route on a failed or empty answer.
    async function check() {
        const { source, model } = draft;
        const { signal } = (checking = new AbortController());
        try {
            const reply = await api(
                router ? 'POST /api/openrouter/models/providers' : 'POST /api/nanogpt/models/providers',
                { body: { model }, signal },
            );
            if (signal.aborted) return;
            const names = Array.isArray(reply)
                ? reply.filter((name): name is string => !!name)
                : reply.supportsProviderSelection
                  ? reply.providers
                  : [];
            if (names.length) {
                result = { source, model, available: new Set(names), message: 'Showing providers for this model.' };
            } else {
                // NanoGPT also returns an empty list when its upstream lookup fails.
                result = { source, model, message: 'No providers confirmed. Showing all providers.' };
            }
        } catch {
            if (!signal.aborted)
                result = { source, model, message: 'Could not check providers. Showing all providers.' };
        } finally {
            checking = undefined;
        }
    }

    onDestroy(() => checking?.abort());

    function move(index: number, step: number) {
        const [id] = order.splice(index, 1);
        order.splice(index + step, 0, id);
    }
</script>

<div class="space-y-2 border-t border-edge pt-2">
    <div class="flex flex-wrap items-center justify-between gap-x-1">
        <h4 class="font-medium">Routing</h4>
        {#if draft.model && (!router || draft.model.includes('/'))}
            <button type="button" class="min-h-11 text-accent" onclick={() => (checking ? checking.abort() : check())}>
                {checking ? 'Cancel check' : 'Check providers'}
            </button>
        {/if}
    </div>
    {#if checked}
        <p class="text-[13px] text-soft" role="status">{checked.message}</p>
    {/if}
    {#if router}
        <p class="text-[13px] text-soft">
            {order.length ? 'Try these providers in order.' : 'OpenRouter chooses unless you add a provider.'}
        </p>
        {#each order as name, index (index)}
            <div class="flex items-center border-t border-edge">
                <span class="min-w-0 grow wrap-anywhere">
                    {index + 1}. {name}
                    {#if available && !available.has(name)}
                        <span class="block text-xs text-soft">Unavailable</span>
                    {/if}
                </span>
                {#if order.length > 1}
                    <button
                        type="button"
                        class="drawer-action shrink-0 disabled:opacity-30"
                        aria-label={'Move ' + name + ' up'}
                        disabled={!index}
                        onclick={() => move(index, -1)}
                    >
                        <ArrowUp size={16} />
                    </button>
                    <button
                        type="button"
                        class="drawer-action shrink-0 disabled:opacity-30"
                        aria-label={'Move ' + name + ' down'}
                        disabled={index === order.length - 1}
                        onclick={() => move(index, 1)}
                    >
                        <ArrowDown size={16} />
                    </button>
                {/if}
                <button
                    type="button"
                    class="drawer-action shrink-0"
                    aria-label={'Remove ' + name}
                    onclick={() => order.splice(index, 1)}
                >
                    <X size={16} />
                </button>
            </div>
        {/each}
        {#if choices.length}
            <select
                class="field"
                aria-label="Add provider"
                onchange={(event) => {
                    if (event.currentTarget.value) order.push(event.currentTarget.value);
                    event.currentTarget.value = '';
                }}
            >
                <option value="">Add provider</option>
                {#each choices as item (item.id)}<option value={item.id}>{item.label}</option>{/each}
            </select>
        {/if}
        {#if order.length}
            <label class="flex min-h-10 items-center gap-2">
                <input type="checkbox" bind:checked={options.openrouter_allow_fallbacks} />Allow fallback providers
            </label>
            {#if available && !options.openrouter_allow_fallbacks && !order.some((id) => available?.has(id))}
                <p role="alert" class="text-accent">
                    None of these providers serve this model. Add one that does or allow fallback providers.
                </p>
            {/if}
        {/if}
        <label class="flex min-h-10 items-center gap-2">
            <input type="checkbox" bind:checked={options.openrouter_use_fallback} />Allow fallback models
        </label>
        <fieldset>
            <legend>Quantization <span class="text-xs text-soft">· Leave empty for any</span></legend>
            <div class="mt-1 grid grid-cols-3 gap-1">
                {#each quantizations as format (format)}
                    <label class="flex min-h-10 items-center gap-1 text-xs wrap-anywhere">
                        <input
                            type="checkbox"
                            class="shrink-0 accent-accent"
                            bind:group={options.openrouter_quantizations}
                            value={format}
                        />
                        {format === 'unknown' ? 'Unknown' : format.toUpperCase()}
                    </label>
                {/each}
            </div>
        </fieldset>
    {:else}
        <label class="block">
            Model provider
            <select class="field" bind:value={options.nanogpt_provider}>
                <option value="">Auto</option>
                {#each choices as item (item.id)}<option value={item.id}>{item.label}</option>{/each}
            </select>
        </label>
        {#if available && options.nanogpt_provider && !available.has(options.nanogpt_provider)}
            <p role="alert" class="text-accent">
                This provider is unavailable for this model. Choose Auto or another provider.
            </p>
        {/if}
        <label class="flex min-h-10 items-center gap-2">
            <input type="checkbox" bind:checked={options.nanogpt_payg_override} />Use pay-as-you-go billing
        </label>
    {/if}
</div>
