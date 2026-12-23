<script lang="ts">
    import Users from '@lucide/svelte/icons/users';

    let { src, name, size }: { src?: string; name: string; size: string } = $props();
    let missing = $state<string>();
</script>

<span
    class={[
        'grid shrink-0 place-items-center overflow-hidden rounded-full bg-ink/10 font-medium text-soft ring-1 ring-edge',
        size,
    ]}
>
    {#if src && missing !== src}
        <img {src} alt="" class="h-full w-full object-cover object-[center_30%]" onerror={() => (missing = src)} />
    {:else if name === 'Group chat'}
        <Users size={20} />
    {:else}
        <span aria-hidden="true">{Array.from(name)[0]}</span>
    {/if}
</span>
