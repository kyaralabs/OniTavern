<script lang="ts">
    import ChevronDown from '@lucide/svelte/icons/chevron-down';
    import type { Snippet } from 'svelte';

    let { title, hint, children }: { title: string; hint: string; children: Snippet } = $props();
</script>

<details class="group/section border-t border-edge">
    <summary class="flex min-h-14 cursor-pointer items-center gap-2 px-3 py-2 hover:bg-ink/5">
        <span class="min-w-0 grow">
            <span class="block font-medium">{title}</span>
            <span class="block text-[13px] text-soft">{hint}</span>
        </span>
        <ChevronDown size={16} class="shrink-0 text-soft group-open/section:rotate-180" />
    </summary>
    <div class="space-y-2 px-3 pb-3">{@render children()}</div>
</details>
