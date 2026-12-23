<script lang="ts">
    import type { Tag } from './tags.ts';
    let { tag }: { tag: Tag } = $props();
</script>

<span
    class="inline-block max-w-full truncate rounded-md bg-ink/10 px-2 py-0.5 text-xs font-medium text-ink"
    style:background-color={tag.color}
    style:color={tag.color2}
    title={tag.name}
>
    {tag.name}
</span>
