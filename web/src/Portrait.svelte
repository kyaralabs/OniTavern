<script module lang="ts">
    import { createContext } from 'svelte';

    const [getAvatarStyle, setAvatarStyle] = createContext<() => number>();
    export { setAvatarStyle };
</script>

<script lang="ts">
    import Users from '@lucide/svelte/icons/users';

    let { src, name, size }: { src?: string; name: string; size: string } = $props();
    const style = getAvatarStyle();
    let missing = $state<string>();
</script>

<span
    class={[
        'relative grid shrink-0 place-items-center overflow-hidden bg-ink/10 font-medium text-soft ring-1 ring-edge',
        size,
        ['rounded-full', 'h-auto! aspect-[3/4] rounded-md', 'rounded-xs', 'rounded-[10px]'][style()],
    ]}
>
    {#if src && missing !== src}
        <img
            {src}
            alt=""
            class="absolute inset-0 h-full w-full object-cover object-[center_30%]"
            onerror={() => (missing = src)}
        />
    {:else if name === 'Group chat'}
        <Users size={20} />
    {:else}
        <span aria-hidden="true">{Array.from(name)[0]}</span>
    {/if}
</span>
