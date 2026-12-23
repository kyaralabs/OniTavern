<script lang="ts">
    import Brain from '@lucide/svelte/icons/brain';
    import { chatRow } from '../../shared/contracts/responses.ts';
    import { chatDate, messagePortrait, type ChatRows, type Target } from './chat.ts';
    import { renderMarkdown } from './markdown.ts';
    import Portrait from './Portrait.svelte';

    let { raw, target, userAvatar }: { raw: ChatRows[number]; target: Target; userAvatar: string } = $props();
    const row = $derived(chatRow.safeParse(raw).data);
    const date = $derived(chatDate(row?.send_date));
    const display = $derived(row?.extra?.display_text);
    const text = $derived(typeof display === 'string' && display ? display : row?.mes);
    const reasoning = $derived(row?.extra?.reasoning_display_text || row?.extra?.reasoning);
    const name = $derived(row?.name || (row?.is_user ? 'You' : 'System'));
</script>

<article class={['chat-message', row?.is_user && 'user-message']}>
    <Portrait src={row && messagePortrait(row, target, userAvatar)} {name} size="size-[34px] sm:size-[46px]" />
    <div class="flex min-h-[34px] min-w-0 flex-wrap items-center gap-x-2">
        <h3 class="font-semibold tracking-tight wrap-anywhere">{name}</h3>
        {#if date}
            <time class="text-xs text-soft" datetime={date.toISOString()} title={date.toLocaleString()}>
                {date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
            </time>
        {/if}
        {#if row?.is_system}<span class="text-xs text-soft">Hidden from prompt</span>{/if}
    </div>
    <div class="col-span-2 min-w-0 sm:col-start-2">
        {#if typeof reasoning === 'string' && reasoning}
            <details class="text-soft">
                <summary class="flex min-h-9 cursor-pointer items-center gap-2 text-[13px]">
                    <Brain size={16} /> Reasoning
                    <span class="text-xs" aria-hidden="true">⌄</span>
                </summary>
                <div class="mb-2 border-l-2 border-edge pl-3 text-sm whitespace-pre-wrap wrap-anywhere">
                    {reasoning}
                </div>
            </details>
        {/if}
        {#if typeof text === 'string' && text}
            <div class="message-text">
                <!-- eslint-disable-next-line svelte/no-at-html-tags -- renderMarkdown sanitizes with DOMPurify. -->
                {@html renderMarkdown(text)}
            </div>
        {:else if !reasoning}
            <p class="text-sm text-soft">{row ? 'Empty message' : 'Could not display this message.'}</p>
        {/if}
    </div>
</article>
