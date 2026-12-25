<script lang="ts">
    import { VList } from 'virtua/svelte';

    let { icons, choose }: { icons: string[][]; choose: (value: string) => void } = $props();
    let query = $state('');
    const results = $derived(icons.filter((names) => names.some((name) => name.includes(query.toLowerCase()))));
    const rows = $derived(
        Array.from({ length: Math.ceil(results.length / 6) }, (_, i) => results.slice(i * 6, i * 6 + 6)),
    );
</script>

<input type="search" class="field mb-2" placeholder="Filter icons" aria-label="Filter icons" bind:value={query} />
{#key query}
    {#if rows.length}
        <VList data={rows} style="height:min(40dvh, 20rem)">
            {#snippet children(row)}
                <div class="grid grid-cols-6">
                    {#each row as names (names)}
                        {const label = $derived(names.map((name) => name.slice(3)).join(', '))}
                        <button
                            class="min-h-11 rounded-lg hover:bg-ink/10 focus-visible:-outline-offset-2"
                            aria-label={label}
                            title={label}
                            onclick={() => choose(names[0])}
                        >
                            <i class={['fa-solid', names[0]]} aria-hidden="true"></i>
                        </button>
                    {/each}
                </div>
            {/snippet}
        </VList>
    {:else}
        <p role="status" class="my-4 text-soft">No matching icons.</p>
    {/if}
{/key}
