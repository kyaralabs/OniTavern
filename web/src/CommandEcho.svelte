<script lang="ts">
    let { title, value, click, extend }: { title: string; value: string; click: () => void; extend: () => void } =
        $props();
</script>

<button class="block w-full text-left whitespace-pre-wrap" onclick={click} onpointerleave={extend}>
    {#if title}
        <!-- eslint-disable-next-line svelte/no-at-html-tags -- Echo escapes text or sanitizes HTML before display. -->
        <strong class="block">{@html title}</strong>
    {/if}
    <!-- eslint-disable-next-line svelte/no-at-html-tags -- Same handling as the title. -->
    {@html value}
</button>
