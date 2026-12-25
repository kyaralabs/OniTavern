<script lang="ts">
    import { renderMarkdown } from './markdown.ts';

    let { text, html }: { text: string; html: boolean } = $props();
</script>

{#if html}
    <div class="message-text">
        <!-- eslint-disable-next-line svelte/no-at-html-tags -- renderMarkdown sanitizes with DOMPurify. -->
        {@html renderMarkdown(text)}
    </div>
{:else}
    <div class="whitespace-pre-wrap">{text}</div>
{/if}
