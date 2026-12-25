<script lang="ts">
    import Brain from '@lucide/svelte/icons/brain';
    import ChevronRight from '@lucide/svelte/icons/chevron-right';
    import { chatRow } from '../../shared/contracts/responses.ts';
    import { chatDate, messagePortrait, type ChatRows, type Target } from './chat.ts';
    import type { ChatSession } from './chat-session.svelte.ts';
    import type { Connection } from './connection.svelte.ts';
    import type { DisplayRegex } from './regex-display.ts';
    import { fields, string } from './fields.ts';
    import { renderMarkdown, sanitizeMessage } from './markdown.ts';
    import { messageAttachments } from './attachments.ts';
    import MessageAttachments from './MessageAttachments.svelte';
    import MessageActions from './MessageActions.svelte';
    import Portrait from './Portrait.svelte';

    let {
        raw,
        target,
        chat,
        connection,
        regex,
        depth,
        index,
    }: {
        raw: ChatRows[number];
        target: Target;
        chat: ChatSession;
        connection: Connection;
        regex?: DisplayRegex;
        depth?: number;
        index: number;
    } = $props();
    const row = $derived(chatRow.safeParse(raw).data);
    const date = $derived(chatDate(row?.send_date));
    const power = $derived(connection.settings?.power_user);
    const display = $derived(row?.extra?.display_text);
    const attachments = $derived(messageAttachments(row?.extra, power?.media_display));
    const hasAttachments = $derived(attachments.media.length || attachments.files.length);
    const hideText = $derived(attachments.media.length && row?.extra?.inline_image === false);
    // A hidden character reply still uses Markdown. System output is already HTML or escaped text.
    const system = $derived(!!row?.is_system && row.name === 'SillyTavern System');
    const text = $derived.by(() => {
        const source = typeof display === 'string' && display ? display : row?.mes;
        if (!source || power?.show_user_prompt_bias !== false || row?.is_user || !row?.name) return source;
        if (system) return source;
        const prefix = displayNames(power.user_prompt_bias);
        return prefix && source.startsWith(prefix) ? source.slice(prefix.length) : source;
    });
    const exclusions = $derived(displayNames(power?.markdown_escape_strings));
    const reasoning = $derived(row?.extra?.reasoning_display_text ?? row?.extra?.reasoning);
    const duration = $derived(row?.extra?.reasoning_duration);
    const thoughts = $derived(typeof reasoning === 'string' && reasoning.trim() ? reasoning : '');
    const options = $derived(fields(power?.reasoning));
    const name = $derived(row?.name || (row?.is_user ? 'You' : 'System'));

    function format(source: string, isReasoning = false) {
        return row && regex ? regex.format(source, row, index, depth, isReasoning) : source;
    }

    // Repainting a streamed reply must never run macros that change chat variables.
    function displayNames(value: unknown) {
        return string(value).replace(/\{\{(user|char)\}\}|<(user|char)>/gi, (token) =>
            /user/i.test(token)
                ? string(connection.settings?.username) || 'User'
                : (!row?.is_user && row?.name) || chat.name,
        );
    }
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
        {#if row && chat.metadata}
            <MessageActions
                {chat}
                {connection}
                {index}
                avatar={target.avatar ?? ''}
                extra={row.extra}
                hidden={!!row.is_system}
            />
        {/if}
    </div>
    <div class="col-span-2 min-w-0 sm:col-start-2">
        {#if thoughts || (options.show_hidden && (duration || reasoning))}
            <details class="group text-soft" data-reasoning={!!thoughts} open={!!thoughts && !!options.auto_expand}>
                <summary class="flex min-h-9 cursor-pointer items-center gap-2 text-[13px]">
                    <Brain size={16} /> Reasoning
                    {#if typeof duration === 'number' && duration > 0}
                        <span class="text-xs tabular-nums">{Math.max(0.1, Math.round(duration / 100) / 10)}s</span>
                    {/if}
                    <ChevronRight class="group-open:rotate-90" size={14} />
                </summary>
                <div class="message-text mb-2 border-l-2 border-edge pl-3 text-sm">
                    {@render content(thoughts ? format(thoughts, true) : 'No reasoning text was saved.')}
                </div>
            </details>
        {/if}
        {#if !hideText && typeof text === 'string' && text}
            <div class={['message-text', system && !text.startsWith('<') && 'whitespace-pre-wrap']}>
                {@render content(system ? text : format(text), system)}
            </div>
        {:else if !reasoning && !hasAttachments}
            <p class="text-sm text-soft">{row ? 'Empty message' : 'Could not display this message.'}</p>
        {/if}
        {#if hasAttachments}
            <MessageAttachments {attachments} {chat} {index} title={row?.extra?.title} />
        {/if}
    </div>
</article>

{#snippet content(source: string, formatted = false)}
    <!-- eslint-disable-next-line svelte/no-at-html-tags -- Both paths sanitize with DOMPurify. -->
    {@html formatted ? sanitizeMessage(source) : renderMarkdown(source, exclusions)}
{/snippet}
