<script lang="ts">
    import Ellipsis from '@lucide/svelte/icons/ellipsis';
    import MessageSquarePlus from '@lucide/svelte/icons/message-square-plus';
    import Search from '@lucide/svelte/icons/search';
    import { getAbortSignal } from 'svelte';
    import { api } from './api.ts';
    import { recentChats, searchChats } from './chat-files.ts';
    import { chatLink, ownerName, portrait, type Target } from './chat.ts';
    import Portrait from './Portrait.svelte';

    let {
        current,
        search = false,
        revision,
        actions,
    }: {
        current?: Target;
        search?: boolean;
        revision: number;
        actions: { start: (avatar: string) => void; open: (target: Target) => void };
    } = $props();

    const batch = 20;
    let limit = $state(batch);
    let load = $state(0);
    let text = $state('');
    let query = $state('');
    const avatar = $derived(search && current?.avatar);
    const chats = $derived.by(() => {
        void load;
        void revision;
        const signal = getAbortSignal();
        return avatar ? searchChats(avatar, query, signal) : recentChats(limit + 1, signal);
    });
</script>

{#snippet start(avatar: string, name: string)}
    <button
        class="mb-3 flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-accent/12 px-2 text-sm font-medium text-accent hover:bg-accent/20"
        onclick={() => actions.start(avatar)}
    >
        <MessageSquarePlus size={18} class="shrink-0" /> <span class="truncate">New chat with {name}</span>
    </button>
{/snippet}

{#if current?.avatar}
    {@render start(current.avatar, ownerName(current.avatar))}
{/if}
{#if avatar}
    <form
        class="mb-3 flex items-center gap-1"
        role="search"
        onsubmit={(event) => {
            event.preventDefault();
            limit = batch;
            query = text.trim();
        }}
    >
        <input
            type="search"
            class="field mt-0 min-w-0 text-base"
            aria-label="Search by title or message"
            placeholder="Title or message"
            bind:value={text}
            oninput={(event) => {
                if (!event.currentTarget.value) query = '';
            }}
        />
        <button class="primary shrink-0 px-3" aria-label="Search"><Search size={18} /></button>
    </form>
{/if}

{#await chats}
    <p role="status" class="p-3 text-sm text-soft">Loading chats…</p>
{:then list}
    {const latest = $derived(list.find((item) => item.avatar)?.avatar)}
    {#if !current && latest}
        {@render start(latest, ownerName(latest))}
    {/if}
    {#each list.slice(0, limit) as item (chatLink(item))}
        {const name = $derived(ownerName(item.avatar, 'group' in item ? item.group : undefined))}
        {const active = $derived(current && chatLink(current) === chatLink(item))}
        <div class={['flex items-center rounded-xl hover:bg-ink/6', active && 'bg-ink/6']}>
            <a
                href={chatLink(item)}
                aria-current={active ? 'page' : undefined}
                class="flex min-w-0 flex-1 items-center gap-3 rounded-xl px-2 py-3 text-left focus-visible:bg-ink/8"
            >
                {#if !avatar}
                    <Portrait src={item.avatar ? portrait(item.avatar) : undefined} {name} size="size-11" />
                {/if}
                <span class="min-w-0 flex-1">
                    <span class="flex items-baseline gap-2">
                        <span class={['truncate font-semibold', active && 'text-accent']}>
                            {avatar ? item.file : name}
                        </span>
                        {#if item.date}
                            <time class="ml-auto shrink-0 text-xs text-soft" datetime={item.date.toISOString()}>
                                {item.date.toLocaleDateString()}
                            </time>
                        {/if}
                    </span>
                    {#if !avatar}<span class="block truncate text-sm text-soft">{item.file}</span>{/if}
                    <span class="block truncate text-sm text-soft">{item.preview}</span>
                </span>
            </a>
            <button
                type="button"
                class="grid size-11 shrink-0 place-items-center rounded-lg text-soft hover:bg-ink/8 hover:text-ink"
                aria-label={'Options for ' + item.file}
                onclick={() => actions.open(item)}
            >
                <Ellipsis size={19} />
            </button>
        </div>
    {:else}
        {#if current}
            <p class="p-3 text-sm text-soft">{query ? 'No matching chats.' : 'No saved chats.'}</p>
        {:else}
            {#await
                api('POST /api/characters/all', { query: { compact: 'true' }, signal: getAbortSignal() }) then cards
            }
                {#if cards.length === 1}
                    {@render start(cards[0].avatar, cards[0].name)}
                {:else}
                    <p class="p-3 text-sm text-soft">
                        Choose a character in the current interface to start your first chat.
                    </p>
                {/if}
            {:catch}
                <p role="alert" class="p-3 text-sm">Could not load characters.</p>
            {/await}
        {/if}
    {/each}
    {#if list.length > limit}
        <button class="min-h-11 w-full text-sm text-accent" onclick={() => (limit += batch)}>Show more chats</button>
    {/if}
{:catch}
    <p role="alert" class="p-3 text-sm">Could not load chats.</p>
    <button class="primary" onclick={() => load++}>Try again</button>
{/await}
