<script lang="ts">
    import { onDestroy } from 'svelte';
    import { api } from './api.ts';
    import type { Source } from './providers.ts';

    let { source }: { source: Source } = $props();
    const pages: Partial<Record<Source, string>> = {
        openai: 'https://platform.openai.com/account/usage',
        openrouter: 'https://openrouter.ai/settings/credits',
        nanogpt: 'https://nano-gpt.com/balance',
        electronhub: 'https://playground.electronhub.ai/console',
        chutes: 'https://chutes.ai/app/api/billing-balance',
        workers_ai: 'https://dash.cloudflare.com/?to=/:account/workers-and-pages',
    };
    const url = $derived(pages[source]);
    const controller = new AbortController();
    onDestroy(() => controller.abort());
    let loading = $state(false);
    let lines = $state<string[]>([]);

    async function check() {
        loading = true;
        lines = [];
        try {
            const reply = await api(
                source === 'openrouter' ? 'POST /api/openrouter/credits' : 'POST /api/nanogpt/credits',
                { signal: controller.signal },
            );
            if ('remaining' in reply) {
                lines = [`$${reply.remaining.toFixed(2)} remaining`];
                return;
            }
            lines = [`$${reply.usd_balance.toFixed(2)} · ${reply.nano_balance.toFixed(3)} NANO`];
            const sub = reply.subscription;
            if (!sub) return;
            const end = Date.parse(sub.period.currentPeriodEnd);
            lines.push(
                Number.isFinite(end) ? 'Subscribed until ' + new Date(end).toLocaleDateString() : 'Subscription active',
            );
            function usage(label: string, bucket: { used: number; remaining: number } | null, limit: number) {
                if (bucket)
                    lines.push(
                        `${label} · ${bucket.used.toLocaleString()} of ${limit.toLocaleString()} used, ${bucket.remaining.toLocaleString()} left`,
                    );
            }
            usage('Weekly tokens', sub.weekly_tokens, sub.limits.weeklyInputTokens);
            usage('Daily tokens', sub.daily_tokens, sub.limits.dailyInputTokens);
            usage('Daily images', sub.daily_images, sub.limits.dailyImages);
        } catch {
            lines = ['Could not check the balance. Check your saved key and try again.'];
        } finally {
            loading = false;
        }
    }
</script>

{#if url}
    <div class="flex flex-wrap items-center justify-between gap-2 text-sm text-accent">
        {#if source === 'openrouter' || source === 'nanogpt'}
            <button type="button" class="min-h-11" disabled={loading} onclick={check}>
                {loading ? 'Checking…' : 'Check balance'}
            </button>
        {/if}
        <a class="inline-flex min-h-11 items-center" href={url} target="_blank" rel="noopener noreferrer">
            {source === 'workers_ai' ? 'Find account ID' : source === 'openai' ? 'View usage' : 'View billing'} ↗
        </a>
    </div>
    {#if lines.length}
        <div role="status" class="space-y-1 text-[13px] wrap-anywhere">
            {#each lines as line (line)}<p>{line}</p>{/each}
        </div>
    {/if}
{/if}
