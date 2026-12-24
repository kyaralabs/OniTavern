<script lang="ts">
    import { untrack } from 'svelte';
    import { VList } from 'virtua/svelte';

    let {
        names,
        selected,
        change,
        disabled = false,
    }: {
        names: string[];
        selected: string[];
        change: (names: string[]) => void;
        disabled?: boolean;
    } = $props();
    const original = untrack(() => selected);
    let query = $state('');
    const available = $derived(new Set(names));
    const checked = $derived(new Set(selected));
    const books = $derived(
        [...new Set([...original, ...checked])].filter((name) => !available.has(name)).concat(names),
    );
    const results = $derived(books.filter((name) => name.toLowerCase().includes(query.trim().toLowerCase())));
</script>

{#if books.length > 6 || query}
    <input
        type="search"
        class="field mb-2 text-base sm:text-sm"
        placeholder="Filter books"
        aria-label="Filter books"
        bind:value={query}
    />
{/if}
{#if results.length}
    <div style:height={Math.min(264, results.length * 44) + 'px'}>
        {#key query}
            <VList data={results} getKey={(name) => name} class="overscroll-contain">
                {#snippet children(name)}
                    <label class="chat-option min-h-11">
                        <input
                            type="checkbox"
                            class="accent-accent"
                            {disabled}
                            checked={checked.has(name)}
                            onchange={(event) =>
                                change(
                                    event.currentTarget.checked
                                        ? [...selected, name]
                                        : selected.filter((item) => item !== name),
                                )
                            }
                        />
                        <span class="min-w-0 wrap-anywhere">{name}{available.has(name) ? '' : ' (missing)'}</span>
                    </label>
                {/snippet}
            </VList>
        {/key}
    </div>
{:else}
    <p class="py-2 text-soft">{query ? 'No matching books.' : 'Create or import a book in Lorebooks first.'}</p>
{/if}
