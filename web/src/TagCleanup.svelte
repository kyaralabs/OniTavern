<script lang="ts">
    import { getAbortSignal } from 'svelte';
    import type { TagData } from '../../shared/contracts/settings.ts';
    import { api } from './api.ts';
    import { listCharacters } from './characters.ts';
    import { usageCounts } from './tags.ts';

    let { data, close }: { data: TagData; close: () => void } = $props();

    async function missingKeys(signal: AbortSignal) {
        const [cards, groups] = await Promise.all([listCharacters(signal), api('POST /api/groups/all', { signal })]);
        const known = new Set([...cards.map((card) => card.avatar), ...groups.map((group) => String(group.id))]);
        return Object.keys(data.tag_map).filter((key) => !known.has(key));
    }

    const missing = $derived(missingKeys(getAbortSignal()));
    const counts = $derived(usageCounts(data));
    const unused = $derived(data.tags.filter((tag) => !counts.has(tag.id)));
    let clearMissing = $state(false);

    function prune(keys: string[]) {
        data.tags = data.tags.filter((tag) => counts.has(tag.id));
        if (clearMissing) for (const key of keys) delete data.tag_map[key];
        close();
    }
</script>

<p class="mt-4">
    Remove {unused.length} {unused.length === 1 ? 'tag' : 'tags'} with no assignments? Lorebook filters won’t be
    updated.
</p>
<p class="mt-2 max-h-32 overflow-y-auto wrap-anywhere text-soft">{unused.map((tag) => tag.name).join(', ')}</p>
{#await missing}
    <p role="status" class="mt-3">Checking characters and groups…</p>
{:then keys}
    {#if keys.length}
        <label class="mt-3 flex items-center gap-2">
            <input type="checkbox" class="size-4 shrink-0 accent-accent" bind:checked={clearMissing} />
            Also forget assignments for these missing or unreadable characters and groups
        </label>
        <p class="mt-1 max-h-32 overflow-y-auto wrap-anywhere text-soft">{keys.join(', ')}</p>
    {/if}
    <div class="mt-4 flex justify-end gap-4">
        <button onclick={close}>Cancel</button>
        <button class="primary" disabled={!unused.length && !clearMissing} onclick={() => prune(keys)}>
            Remove unused
        </button>
    </div>
{:catch}
    <p class="my-3 text-accent" role="alert">Could not verify the character and group lists. Nothing was removed.</p>
    <button class="primary" onclick={close}>Back</button>
{/await}
