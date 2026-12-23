<script lang="ts">
    import ArrowDown from '@lucide/svelte/icons/arrow-down';
    import { onMount, tick } from 'svelte';
    import type { ChatRows, Target } from './chat.ts';
    import Message from './Message.svelte';

    let { messages, target, userAvatar }: { messages: ChatRows; target: Target; userAvatar: string } = $props();
    const batch = 30;
    let log: HTMLElement;
    let history: HTMLDivElement;
    let count = $state(batch);
    let atBottom = $state(true);
    let loading = false;
    const start = $derived(Math.max(0, messages.length - count));

    function latest() {
        log.scrollTop = log.scrollHeight;
    }

    async function older() {
        const first = history.firstElementChild;
        if (!start || loading || !first) return;
        loading = true;
        const top = first.getBoundingClientRect().top;
        count += batch;
        await tick();
        // Measure the actual shift. Some browsers already anchor the scroll position.
        log.scrollTop += first.getBoundingClientRect().top - top;
        loading = false;
    }

    function onScroll() {
        atBottom = log.scrollHeight - log.clientHeight - log.scrollTop < 24;
        if (log.scrollTop < 100) void older();
    }

    onMount(() => {
        latest();
        const resize = new ResizeObserver(() => {
            if (atBottom) latest();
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
    >
        {#if start}
            <button type="button" class="min-h-11 w-full text-sm text-accent hover:bg-ink/5" onclick={older}>
                Show older messages
            </button>
        {/if}
        <div bind:this={history}>
            {#each messages.slice(start) as raw, index (start + index)}
                <Message {raw} {target} {userAvatar} />
            {:else}
                <p class="p-6 text-center text-soft">This chat has no messages yet.</p>
            {/each}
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
