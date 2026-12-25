<script lang="ts">
    import { parts } from './reasoning.ts';
    import Brain from '@lucide/svelte/icons/brain';
    import ChevronRight from '@lucide/svelte/icons/chevron-right';
    import { on } from 'svelte/events';
    import { systemAvatar } from '#shared/slash-commands/messages.js';
    import { chatRow } from '../../shared/contracts/responses.ts';
    import { chatDate, messagePortrait, type ChatRows, type Target } from './chat.ts';
    import type { ChatSession } from './chat-session.svelte.ts';
    import type { Connection } from './connection.svelte.ts';
    import type { DisplayRegex } from './regex-display.ts';
    import { fields, string } from './fields.ts';
    import { renderMarkdown, sanitizeMessage } from './markdown.ts';
    import { messageAttachments } from './attachments.ts';
    import { swipeIndex } from './swipes.ts';
    import MessageAttachments from './MessageAttachments.svelte';
    import MessageActions from './MessageActions.svelte';
    import Portrait from './Portrait.svelte';
    import mark from './oni.svg';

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
    const documentMode = $derived(power?.chat_display === 2);
    const hideAvatar = $derived(documentMode || power?.hideChatAvatars_enabled);
    const api = $derived(string(row?.extra?.api));
    const model = $derived([api, string(row?.extra?.model)].filter(Boolean).join(' – '));
    const tokens = $derived(row?.extra?.token_count);
    const timer = $derived.by(() => {
        if (power?.timer_enabled === false || !row?.gen_started || !row.gen_finished) return;
        const start = chatDate(String(row.gen_started));
        const end = chatDate(String(row.gen_finished));
        if (start && end && end >= start) return ((end.getTime() - start.getTime()) / 1000).toFixed(1) + 's';
    });
    const calls = $derived(parts(row?.extra?.tool_invocations));
    const steps = $derived(parts(row?.extra?.swipe_tool_calls));
    const display = $derived(row?.extra?.display_text);
    const attachments = $derived(messageAttachments(row?.extra, power?.media_display));
    const hasAttachments = $derived(attachments.media.length || attachments.files.length);
    const hideText = $derived(
        attachments.media.some((item) => item.type === 'image') && row?.extra?.inline_image === false,
    );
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
    const name = $derived(system ? 'System' : row?.name || (row?.is_user ? 'You' : 'System'));
    const systemIcon = $derived(system && (!row?.force_avatar || row.force_avatar === systemAvatar));
    let actions = $state<MessageActions>();

    export function edit() {
        actions?.edit();
    }

    // Click-to-edit is an optional shortcut for the Edit button. Leave embedded
    // links, disclosure controls and text selection to the browser.
    function clickToEdit(body: HTMLDivElement) {
        if (!(power?.click_to_edit ?? documentMode)) return;
        return on(body, 'click', ({ target }) => {
            if (
                !(target instanceof Element) ||
                target.closest('a, summary, button') ||
                window.getSelection()?.toString()
            )
                return;
            const block = target.closest('.message-text');
            if (block) actions?.edit(block.classList.contains('mes_reasoning'));
        });
    }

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

<article class={['mes chat-message', row?.is_user && 'user-message', hideAvatar && 'no-avatar']}>
    {#if !hideAvatar}
        <Portrait
            src={systemIcon ? mark : row && messagePortrait(row, target, connection.userAvatar)}
            {name}
            size="size-[34px] sm:size-[46px]"
        />
    {/if}
    <div class="message-header flex min-h-[34px] min-w-0 flex-wrap items-center gap-x-2">
        <h3 class={['message-name font-semibold tracking-tight wrap-anywhere', documentMode && 'sr-only']}>{name}</h3>
        {#if !documentMode}
            {#if date && power?.timestamps_enabled !== false}
                <time
                    class="timestamp text-xs text-soft"
                    datetime={date.toISOString()}
                    title={[date.toLocaleString(), model].filter(Boolean).join(' · ')}
                >
                    {date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                </time>
            {/if}
            {#if api && power?.timestamp_model_icon}
                <span
                    class="timestamp-icon size-3.5 bg-soft mask-contain mask-center mask-no-repeat"
                    role="img"
                    aria-label={model}
                    title={model}
                    style:mask-image={'url("/img/' + encodeURIComponent(api) + '.svg")'}
                ></span>
            {/if}
            {#if power?.mesIDDisplay_enabled}<span class="mesIDDisplay text-xs text-soft">#{index}</span>{/if}
            {#if timer}<span class="mes_timer text-xs text-soft" title="Generation time">{timer}</span>{/if}
            {#if power?.message_token_count_enabled && typeof tokens === 'number' && tokens > 0}
                <span class="tokenCounterDisplay text-xs text-soft">{tokens} tokens</span>
            {/if}
            {#if power?.show_swipe_num_all_messages && row && !row.is_user && !system && !row.extra?.isSmallSys}
                {const count = $derived((Array.isArray(row.swipes) && row.swipes.length) || 1)}
                {#if index < chat.visible.length - 1 || count === 1}
                    <span class="swipes-counter text-xs text-soft" title="Swipe">{swipeIndex(row) + 1} / {count}</span>
                {/if}
            {/if}
        {/if}
        {#if row?.is_system && !calls.length}<span class="text-xs text-soft">Hidden from prompt</span>{/if}
        {#if row && chat.metadata}
            <MessageActions
                bind:this={actions}
                {chat}
                {connection}
                {index}
                avatar={target.avatar ?? ''}
                extra={row.extra}
                hidden={!!row.is_system}
            />
        {/if}
    </div>
    <div class="message-body col-span-2 min-w-0 sm:col-start-2" {@attach clickToEdit}>
        {#if thoughts || (options.show_hidden && (duration || reasoning))}
            <details class="group text-soft" data-reasoning={!!thoughts} open={!!thoughts && !!options.auto_expand}>
                <summary class="flex min-h-9 cursor-pointer items-center gap-2 text-[13px]">
                    <Brain size={16} /> Reasoning
                    {#if typeof duration === 'number' && duration > 0}
                        <span class="text-xs tabular-nums">{Math.max(0.1, Math.round(duration / 100) / 10)}s</span>
                    {/if}
                    <ChevronRight class="group-open:rotate-90" size={14} />
                </summary>
                <div class="mes_reasoning message-text mb-2 border-l-2 border-edge pl-3 text-sm">
                    {@render content(thoughts ? format(thoughts, true) : 'No reasoning text was saved.')}
                </div>
            </details>
        {/if}
        {#each steps as step, i (i)}
            {@render results(parts(step.tool_invocations), string(step.text))}
        {/each}
        {#if calls.length}
            {@render results(calls)}
        {/if}
        {const toolSummary = $derived(
            calls.length && (text?.startsWith('<details>') || text?.startsWith('Tool calls: ')),
        )}
        {#if !toolSummary && !hideText && typeof text === 'string' && text}
            <div class={['mes_text message-text', system && !text.startsWith('<') && 'whitespace-pre-wrap']}>
                {@render content(system ? text : format(text), system)}
            </div>
        {:else if !reasoning && !hasAttachments && !steps.length && !calls.length}
            <p class="text-sm text-soft">{row ? 'Empty message' : 'Could not display this message.'}</p>
        {/if}
        {#if hasAttachments}
            <MessageAttachments {attachments} {chat} {index} title={row?.extra?.title} />
        {/if}
    </div>
</article>

{#snippet results(items: ReturnType<typeof parts>, intermediate = '')}
    <details class="group mb-1 text-sm">
        <summary class="flex min-h-9 cursor-pointer items-center gap-2 text-soft">
            <ChevronRight class="shrink-0 group-open:rotate-90" size={14} />
            <span class="wrap-anywhere">
                Tool calls · {items.map((item) => string(item.displayName) || string(item.name)).join(', ')}
            </span>
        </summary>
        <div class="space-y-2 border-l-2 border-edge pl-3 wrap-anywhere">
            {#if intermediate}<p class="whitespace-pre-wrap">{intermediate}</p>{/if}
            {#each items as item, i (i)}
                <div>
                    <code>{string(item.name)}({string(item.parameters)})</code>
                    <p class="whitespace-pre-wrap">{string(item.result)}</p>
                </div>
            {/each}
        </div>
    </details>
{/snippet}

{#snippet content(source: string, formatted = false)}
    <!-- eslint-disable-next-line svelte/no-at-html-tags -- Both paths sanitize with DOMPurify. -->
    {@html formatted ? sanitizeMessage(source) : renderMarkdown(source, exclusions)}
{/snippet}
