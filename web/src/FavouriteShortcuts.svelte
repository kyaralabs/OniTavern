<script lang="ts">
    import Portrait from './Portrait.svelte';

    let {
        items,
        disabled,
    }: {
        items: { name: string; src?: string; open: () => void }[];
        disabled: boolean;
    } = $props();
</script>

{#if items.length}
    <div class="mx-1 flex shrink-0 gap-1 overflow-x-auto py-1" role="group" aria-label="Favourite shortcuts">
        {#each items as item (item)}
            <button
                class="grid size-11 shrink-0 place-items-center rounded-lg hover:bg-ink/8 focus-visible:-outline-offset-2"
                aria-label={'Switch to ' + item.name}
                title={item.name}
                {disabled}
                onclick={item.open}
            >
                <Portrait src={item.src} name={item.name} size="size-8" />
            </button>
        {/each}
    </div>
{/if}
