<script lang="ts">
    import ArrowDown from '@lucide/svelte/icons/arrow-down';
    import { onMount, tick, untrack, type Snippet } from 'svelte';
    import type { Target } from './chat.ts';
    import type { ChatSession } from './chat-session.svelte.ts';
    import type { Connection } from './connection.svelte.ts';
    import type { DisplayRegex } from './regex-display.ts';
    import Message from './Message.svelte';

    let {
        chat,
        target,
        connection,
        regex,
        children,
        swipe,
    }: {
        chat: ChatSession;
        target: Target;
        connection: Connection;
        regex?: DisplayRegex;
        children: Snippet;
        swipe?: (direction: number) => void;
    } = $props();
    const messages = $derived(chat.visible);
    const rows: Message[] = [];
    let touch: Touch | undefined;
    function startSwipe(event: TouchEvent) {
        const target = event.target;
        touch =
            swipe &&
            event.touches.length === 1 &&
            target instanceof Element &&
            target.closest('article:last-of-type') &&
            !target.closest('a, pre, details, button')
                ? event.touches[0]
                : undefined;
    }

    function endSwipe(event: TouchEvent) {
        const start = touch;
        touch = undefined;
        const end = event.changedTouches[0];
        if (!start || !end || start.identifier !== end.identifier) return;
        const dx = start.clientX - end.clientX;
        if (Math.abs(dx) > Math.max(50, 2 * Math.abs(start.clientY - end.clientY))) swipe?.(Math.sign(dx));
    }

    const batch = 30;
    let log: HTMLElement;
    let history: HTMLDivElement;
    // Keep the first rendered row stable when a reply arrives. Dropping it
    // would move the browser's scroll anchor just as we start following text.
    let start = $state(untrack(() => Math.max(0, messages.length - batch)));
    // Count subsequent visible messages once for the whole rendered page.
    // A hidden row has a depth but does not increment the preceding row's.
    const depths = $derived.by(() => {
        if (!regex?.limited) return;
        const values: number[] = [];
        let depth = 0;
        for (let i = messages.length - 1; i >= start; i--) {
            values[i - start] = depth;
            if (!messages[i].is_system) depth++;
        }
        return values;
    });
    // A script can cut the whole rendered page in one command.
    $effect(() => {
        if (start && start >= messages.length) start = Math.max(0, messages.length - batch);
    });
    let atBottom = $state(true);
    let followTop = 0;
    let loading = false;

    export function firstDisplayed() {
        return messages.length ? String(start) : undefined;
    }

    export async function editLast(user: boolean) {
        let index = messages.length - 1;
        while (user && index >= 0 && !messages[index].is_user) index--;
        if (index < 0) return;
        if (index < start) await reveal(0, false, index);
        rows[index]?.edit();
    }

    export async function reveal(count: number, scroll: boolean, index?: number) {
        const first = history.firstElementChild;
        const top = first?.getBoundingClientRect().top ?? 0;
        start = Math.max(0, Math.min(start, index ?? start - count));
        atBottom = false;
        await tick();
        if (!log || !history) return;
        if (index !== undefined) {
            const row = history.children.item(index - start);
            row?.scrollIntoView({ block: 'start' });
            if (!document.body.classList.contains('reduced-motion'))
                row?.animate(
                    [{ backgroundColor: 'var(--SmartThemeQuoteColor)' }, { backgroundColor: 'transparent' }],
                    1200,
                );
        } else if (scroll) log.scrollTop = 0;
        else if (first) log.scrollTop += first.getBoundingClientRect().top - top;
    }

    export async function reasoningVisibility(first: number, last: number, open?: boolean) {
        // A preceding command can add the message or its reasoning block.
        await tick();
        if (!history) return;
        for (let id = Math.max(start, first); id <= last && id < messages.length; id++) {
            const row = history.children.item(id - start);
            const block = row?.querySelector<HTMLDetailsElement>(':scope > div > details[data-reasoning]');
            if (block) block.open = block.dataset.reasoning === 'true' && (open ?? !block.open);
        }
    }

    export function latest() {
        atBottom = true;
        log.scrollTop = log.scrollHeight;
        followTop = log.scrollTop;
    }

    async function older() {
        const first = history.firstElementChild;
        if (!start || loading || !first) return;
        loading = true;
        await reveal(batch, false);
        loading = false;
    }

    function onScroll() {
        // A queued scroll can arrive after a script has switched chats.
        if (!log) return;
        // The composer can grow before the previous scroll event arrives.
        // That event is still ours, even if the bottom has since moved.
        if (atBottom && log.scrollTop >= followTop) return;
        atBottom = log.scrollHeight - log.clientHeight - log.scrollTop < 24;
        if (log.scrollTop < 100) void older();
    }

    onMount(() => {
        latest();
        const resize = new ResizeObserver(() => {
            if (log && atBottom) latest();
        });
        resize.observe(history);
        resize.observe(log);
        return () => resize.disconnect();
    });
</script>

<div class="relative min-h-0 flex-1">
    <section
        bind:this={log}
        aria-label="Messages"
        class="h-full overflow-y-auto overscroll-contain [scrollbar-width:thin]"
        onscroll={onScroll}
        ontouchstart={startSwipe}
        ontouchend={endSwipe}
    >
        {#if start}
            <button type="button" class="min-h-11 w-full text-sm text-accent hover:bg-ink/5" onclick={older}>
                Show older messages
            </button>
        {/if}
        <div bind:this={history}>
            {#each messages.slice(start) as raw, index (start + index)}
                {const depth = $derived(depths?.[index])}
                <Message
                    bind:this={rows[start + index]}
                    {raw}
                    {target}
                    {chat}
                    {connection}
                    {regex}
                    {depth}
                    index={start + index}
                />
            {:else}
                <p class="p-6 text-center text-soft">This chat has no messages yet.</p>
            {/each}
            {@render children()}
        </div>
    </section>
    {#if !atBottom}
        <button
            class="absolute right-4 bottom-3 grid size-11 place-items-center rounded-full border border-edge bg-glass shadow-xl hover:text-accent"
            aria-label="Jump to latest message"
            title="Jump to latest message"
            onclick={latest}
        >
            <ArrowDown size={18} />
        </button>
    {/if}
</div>
