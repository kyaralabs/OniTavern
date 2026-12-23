<script lang="ts">
    import Brain from '@lucide/svelte/icons/brain';
    import ChevronRight from '@lucide/svelte/icons/chevron-right';
    import { chatRow } from '../../shared/contracts/responses.ts';
    import { chatDate, messagePortrait, type ChatRows, type Target } from './chat.ts';
    import type { ChatSession } from './chat-session.svelte.ts';
    import type { Connection } from './connection.svelte.ts';
    import { renderMarkdown } from './markdown.ts';
    import { messageAttachments } from './attachments.ts';
    import MessageAttachments from './MessageAttachments.svelte';
    import MessageActions from './MessageActions.svelte';
    import Portrait from './Portrait.svelte';

    let {
        raw,
        target,
        chat,
        connection,
        index,
    }: {
        raw: ChatRows[number];
        target: Target;
        chat: ChatSession;
        connection: Connection;
        index: number;
    } = $props();
    const row = $derived(chatRow.safeParse(raw).data);
    const date = $derived(chatDate(row?.send_date));
    const display = $derived(row?.extra?.display_text);
    const attachments = $derived(messageAttachments(row?.extra, connection.settings?.power_user?.media_display));
    const hasAttachments = $derived(attachments.media.length || attachments.files.length);
    const hideText = $derived(attachments.media.length && row?.extra?.inline_image === false);
    const text = $derived(typeof display === 'string' && display ? display : row?.mes);
    const reasoning = $derived(row?.extra?.reasoning_display_text || row?.extra?.reasoning);
    const duration = $derived(row?.extra?.reasoning_duration);
    const thoughts = $derived(typeof reasoning === 'string' && reasoning.trim() ? reasoning : '');
    const options = $derived(connection.settings?.power_user?.reasoning as Record<string, unknown> | undefined);
    const name = $derived(row?.name || (row?.is_user ? 'You' : 'System'));
</script>

<article class={['chat-message', row?.is_user && 'user-message']}>
    <Portrait
        src={row && messagePortrait(row, target, connection.userAvatar)}
        {name}
        size="size-[34px] sm:size-[46px]"
    />
    <div class="flex min-h-[34px] min-w-0 flex-wrap items-center gap-x-2">
        <h3 class="font-semibold tracking-tight wrap-anywhere">{name}</h3>
        {#if date}
            <time class="text-xs text-soft" datetime={date.toISOString()} title={date.toLocaleString()}>
                {date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
            </time>
        {/if}
        {#if row?.is_system}<span class="text-xs text-soft">Hidden from prompt</span>{/if}
        {#if row && chat.metadata && target.avatar}
            <MessageActions
                {chat}
                {connection}
                {index}
                avatar={target.avatar}
                extra={row.extra}
                hidden={!!row.is_system}
            />
        {/if}
    </div>
    <div class="col-span-2 min-w-0 sm:col-start-2">
        {#if thoughts || (options?.show_hidden && (duration || reasoning))}
            <details class="group text-soft" open={!!thoughts && !!options?.auto_expand}>
                <summary class="flex min-h-9 cursor-pointer items-center gap-2 text-[13px]">
                    <Brain size={16} /> Reasoning
                    {#if typeof duration === 'number' && duration > 0}
                        <span class="text-xs tabular-nums">{Math.max(0.1, Math.round(duration / 100) / 10)}s</span>
                    {/if}
                    <ChevronRight class="group-open:rotate-90" size={14} />
                </summary>
                <div class="message-text mb-2 border-l-2 border-edge pl-3 text-sm">
                    {@render markdown(thoughts || 'No reasoning text was saved.')}
                </div>
            </details>
        {/if}
        {#if !hideText && typeof text === 'string' && text}
            <div class="message-text">
                {@render markdown(text)}
            </div>
        {:else if !reasoning && !hasAttachments}
            <p class="text-sm text-soft">{row ? 'Empty message' : 'Could not display this message.'}</p>
        {/if}
        {#if hasAttachments}
            <MessageAttachments {attachments} {chat} {index} title={row?.extra?.title} />
        {/if}
    </div>
</article>

{#snippet markdown(source: string)}
    <!-- eslint-disable-next-line svelte/no-at-html-tags -- renderMarkdown sanitizes with DOMPurify. -->
    {@html renderMarkdown(source)}
{/snippet}
