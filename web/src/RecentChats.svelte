<script lang="ts">
    import Ellipsis from '@lucide/svelte/icons/ellipsis';
    import MessageSquarePlus from '@lucide/svelte/icons/message-square-plus';
    import Search from '@lucide/svelte/icons/search';
    import { getAbortSignal } from 'svelte';
    import { recentChats, searchAllChats, searchChats } from './chat-files.ts';
    import { chatLink, ownerName, portrait, type Target } from './chat.ts';
    import Portrait from './Portrait.svelte';

    let {
        current,
        drawer = false,
        search = false,
        revision,
        actions,
    }: {
        current?: Target;
        drawer?: boolean;
        search?: boolean;
        revision: number;
        actions: {
            openGroup: (id: string) => void;
            openChat: (avatar: string) => void;
            showOptions: (target: Target) => void;
        };
    } = $props();

    const batch = 20;
    let limit = $state(batch);
    let load = $state(0);
    let text = $state('');
    let query = $state('');
    let scoped = $state<boolean>();
    const currentLink = $derived(current && chatLink(current));
    const within = $derived((scoped ?? search) && current);
    const chats = $derived.by(() => {
        void load;
        void revision;
        const signal = getAbortSignal();
        if (within) return searchChats(within.avatar ?? '', query, signal, within.group);
        if (query) return searchAllChats(query, signal);
        return recentChats(limit + (current ? 2 : 1), signal);
    });

    function filter(withCharacter: boolean) {
        scoped = withCharacter;
        limit = batch;
        query = text.trim();
    }
</script>

{#snippet start(avatar?: string, group?: string)}
    <button
        class="mb-4 flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-accent/12 px-2 text-sm font-medium text-accent hover:bg-accent/20 sm:min-h-10"
        aria-label={'New chat with ' + ownerName(avatar, group)}
        onclick={() => (group ? actions.openGroup(group) : actions.openChat(avatar!))}
    >
        <MessageSquarePlus size={18} class="shrink-0" />
        <span class="truncate">{current ? 'New chat' : 'New chat with ' + ownerName(avatar, group)}</span>
    </button>
{/snippet}

{#snippet row(item: Target & { name?: string }, active: boolean, preview?: string, date?: Date)}
    {const name = $derived(item.name || ownerName(item.avatar, item.group))}
    <div class={['flex items-center rounded-[10px]', active ? 'mb-3.5 bg-accent/12 text-accent' : 'hover:bg-ink/6']}>
        <a
            href={chatLink(item)}
            aria-current={active ? 'page' : undefined}
            aria-label={active ? 'Resume current chat' : undefined}
            class="flex min-w-0 flex-1 items-center gap-3 rounded-lg px-2 py-2.5 text-left focus-visible:bg-ink/8"
        >
            {#if item.group}<span class="sr-only">Group chat</span>{/if}
            <Portrait
                src={item.avatar ? portrait(item.avatar) : undefined}
                {name}
                size={drawer ? 'size-9' : 'size-11'}
            />
            <span class="min-w-0 flex-1">
                {#if drawer}
                    <span
                        class={['block truncate text-sm', active ? 'font-semibold' : 'font-medium']}
                        title={item.file}
                    >
                        {item.file}
                    </span>
                    <span class="block truncate text-[13px] text-soft">
                        {active ? 'Current · ' + name : name + (preview ? ' · ' + preview : '')}
                    </span>
                {:else}
                    <span class="flex items-baseline gap-2">
                        <span class="truncate font-semibold">{name}</span>
                        {#if date}
                            <time class="ml-auto shrink-0 text-xs text-soft" datetime={date.toISOString()}>
                                {date.toLocaleDateString()}
                            </time>
                        {/if}
                    </span>
                    <span class="block truncate text-sm text-soft">{item.file}</span>
                    <span class="block truncate text-sm text-soft">{preview}</span>
                {/if}
            </span>
        </a>
        <button
            type="button"
            class={[
                'grid size-11 shrink-0 place-items-center rounded-lg hover:bg-ink/8 hover:text-ink',
                !active && 'text-soft',
            ]}
            aria-label={active ? 'Chat options' : 'Options for ' + item.file}
            onclick={() => actions.showOptions(item)}
        >
            <Ellipsis size={19} />
        </button>
    </div>
{/snippet}

{#if current}
    {@render row(current, true)}
    {@render start(current.avatar, current.group)}
{/if}
{#if drawer}
    <form
        class="mb-2.5 flex items-center rounded-lg border border-edge bg-ink/4 focus-within:border-accent/70"
        role="search"
        onsubmit={(event) => {
            event.preventDefault();
            filter(!!within);
        }}
    >
        <button
            class="grid size-11 shrink-0 place-items-center rounded-lg text-soft hover:text-ink"
            aria-label="Search"
        >
            <Search size={17} />
        </button>
        <input
            type="search"
            class="h-11 min-w-0 flex-1 pr-3 text-base placeholder:text-soft focus-visible:outline-none! sm:text-sm"
            aria-label={within ? 'Search by title or message' : 'Search by title, character or preview'}
            placeholder={within ? 'Title or message' : current ? 'Search other chats' : 'Search chats'}
            bind:value={text}
            oninput={(event) => {
                if (!event.currentTarget.value) query = '';
            }}
        />
    </form>
    {#if current}
        {const tab =
            'min-h-11 rounded-lg px-2.5 text-sm font-medium text-soft hover:bg-ink/6 aria-pressed:bg-accent/12 aria-pressed:text-accent sm:min-h-10'}
        <div class="mb-2 flex gap-1">
            <button class={[tab, 'shrink-0']} aria-pressed={!within} onclick={() => filter(false)}>All chats</button>
            <button class={[tab, 'truncate']} aria-pressed={!!within} onclick={() => filter(true)}>
                With {ownerName(current.avatar, current.group)}
            </button>
        </div>
    {/if}
{/if}

{#await chats}
    <p role="status" class="p-3 text-sm text-soft">Loading chats…</p>
{:then list}
    {const latest = $derived(list.find((item) => item.avatar)?.avatar)}
    {const others = $derived(currentLink ? list.filter((item) => chatLink(item) !== currentLink) : list)}
    {#if !current && latest && !query}
        {@render start(latest)}
    {/if}
    {#each others.slice(0, limit) as item (chatLink(item))}
        {@render row(item, false, item.preview, item.date)}
    {:else}
        <p class="p-3 text-sm text-soft">
            {query ? 'No matching chats.' : current ? 'No other chats.' : 'No saved chats.'}
        </p>
    {/each}
    {#if others.length > limit}
        <button class="min-h-11 w-full text-sm text-accent" onclick={() => (limit += batch)}>Show more chats</button>
    {/if}
{:catch}
    <p role="alert" class="p-3 text-sm">Could not load chats.</p>
    <button class="primary" onclick={() => load++}>Try again</button>
{/await}
