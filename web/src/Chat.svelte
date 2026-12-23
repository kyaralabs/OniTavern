<script lang="ts">
    import ArrowRight from '@lucide/svelte/icons/arrow-right';
    import SendHorizontal from '@lucide/svelte/icons/send-horizontal';
    import Square from '@lucide/svelte/icons/square';
    import { getAbortSignal, onDestroy } from 'svelte';
    import type { ChatSession } from './chat-session.svelte.ts';
    import type { Target } from './chat.ts';
    import type { Connection } from './connection.svelte.ts';
    import MessageList from './MessageList.svelte';

    let {
        chat,
        target,
        connection,
        handoff,
    }: {
        chat: ChatSession;
        target: Target;
        connection: Connection;
        handoff: (event: MouseEvent) => void;
    } = $props();
    let list: MessageList;
    const available = $derived.by(() => {
        if (target.group) return 'Group chats are read-only here.';
        const { avatar, file } = target;
        const { metadata, messages } = chat;
        if (!avatar || !metadata) return 'This chat is read-only here.';
        if (connection.stale) return 'Settings changed in another tab. Reload settings in API connections.';
        if (connection.loading) return 'Loading settings…';
        const settings = connection.settings;
        if (!settings) return 'Could not load settings.';
        if (connection.dirty || connection.pending) return 'Save your connection to send messages.';
        if (!connection.active) return 'Sending here requires a saved Custom connection.';
        const signal = getAbortSignal();
        return import('./generation.ts')
            .then(({ prepareChat }) =>
                prepareChat(avatar, settings, metadata, messages, signal, file, connection.worldNames),
            )
            .catch((error: unknown) => (error instanceof Error ? error.message : 'This chat is read-only here.'));
    });

    onDestroy(() => chat.controller?.abort());
</script>

<MessageList bind:this={list} messages={chat.visible} {target} userAvatar={connection.userAvatar} />

<footer
    class="max-h-[55dvh] shrink-0 overflow-y-auto border-t border-edge bg-glass px-2.5 pb-3 text-[13px] sm:px-4 sm:pb-3.5"
>
    {#if chat.error}
        <p role="alert" class="pt-2 wrap-anywhere text-accent">{chat.error}</p>
    {/if}
    {#if chat.saveError}
        <div class="flex items-center gap-2 pt-2">
            <p role="alert" class="grow wrap-anywhere">{chat.saveError}</p>
            <button type="button" class="primary shrink-0" onclick={() => chat.retrySave()}>Retry save</button>
        </div>
    {/if}
    {#await available}
        <p class="flex min-h-11 items-center px-1 text-soft" role="status">Preparing chat…</p>
    {:then prepared}
        <div class="flex items-center justify-between gap-2 px-1 text-soft">
            <span class="min-w-0 wrap-anywhere" role="status">
                {#if chat.controller}
                    Generating…
                {:else if chat.pending}
                    Saving…
                {:else if typeof prepared === 'string'}
                    {prepared}
                {:else}
                    <span class="block truncate">Custom{connection.model ? ' · ' + connection.model : ''}</span>
                {/if}
            </span>
            <a class="flex min-h-11 shrink-0 items-center gap-1 text-accent" href="/" onclick={handoff}>
                Open current interface <ArrowRight size={15} />
            </a>
        </div>
        {#if typeof prepared !== 'string' || chat.controller}
            <form
                class="flex items-end gap-1 rounded-xl border border-edge bg-ink/4 p-1 text-base focus-within:border-accent/70 sm:p-1.5"
                onsubmit={(event) => {
                    event.preventDefault();
                    if (chat.pending || chat.saveError || typeof prepared === 'string' || !chat.draft.trim()) return;
                    const text = chat.draft;
                    chat.draft = '';
                    list.latest();
                    chat.send(prepared, text);
                }}
            >
                <textarea
                    class="max-h-[25dvh] min-h-11 min-w-0 flex-1 resize-none px-2 py-2.5 leading-6 [field-sizing:content] placeholder:text-soft/70 focus-visible:outline-none! sm:min-h-[38px] sm:py-1.75"
                    aria-label="Message"
                    placeholder={'Message ' + chat.name + '…'}
                    rows="1"
                    enterkeyhint="send"
                    bind:value={chat.draft}
                    onkeydown={(event) => {
                        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
                            event.preventDefault();
                            event.currentTarget.form?.requestSubmit();
                        }
                    }}
                ></textarea>
                {#if chat.controller}
                    <button
                        class="primary size-11 shrink-0 px-0 sm:size-[38px] sm:min-h-0"
                        type="button"
                        aria-label="Stop"
                        title="Stop"
                        onclick={() => chat.controller?.abort()}
                    >
                        <Square size={16} fill="currentColor" />
                    </button>
                {:else}
                    <button
                        class="primary size-11 shrink-0 px-0 sm:size-[38px] sm:min-h-0"
                        type="submit"
                        aria-label="Send"
                        title="Send"
                        disabled={!!chat.pending || !!chat.saveError || !chat.draft.trim()}
                    >
                        <SendHorizontal size={21} />
                    </button>
                {/if}
            </form>
        {/if}
    {/await}
</footer>
