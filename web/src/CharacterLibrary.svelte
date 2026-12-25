<script lang="ts">
    import Users from '@lucide/svelte/icons/users';
    import ArrowDownWideNarrow from '@lucide/svelte/icons/arrow-down-wide-narrow';
    import FileUp from '@lucide/svelte/icons/file-up';
    import Pencil from '@lucide/svelte/icons/pencil';
    import Plus from '@lucide/svelte/icons/plus';
    import ListFilter from '@lucide/svelte/icons/list-filter';
    import Tags from '@lucide/svelte/icons/tags';
    import Search from '@lucide/svelte/icons/search';
    import Star from '@lucide/svelte/icons/star';
    import { onMount } from 'svelte';
    import { toast } from 'svelte-sonner';
    import { VList, type VListHandle } from 'virtua/svelte';
    import { getCharacter, listCharacters, updateCharacter, type Character } from './characters.ts';
    import { searchChats } from './chat-files.ts';
    import { fileLabel, portrait } from './chat.ts';
    import { string } from './fields.ts';
    import type { Connection } from './connection.svelte.ts';
    import { libraryTags, type TagView } from './tags.ts';
    import TagDialog from './TagDialog.svelte';
    import TagBadge from './TagBadge.svelte';
    import FavouriteShortcuts from './FavouriteShortcuts.svelte';
    import Portrait from './Portrait.svelte';

    let {
        connection,
        current,
        openChat,
        edit,
        showImport,
        showPersonas,
        showGroups,
        busy,
    }: {
        connection: Connection;
        current?: string;
        edit: (card: Character | null) => void;
        showImport: () => void;
        showGroups: () => void;
        showPersonas: () => void;
        openChat: (avatar: string, file?: string) => void;
        busy: boolean;
    } = $props();

    type Card = Awaited<ReturnType<typeof listCharacters>>[number];
    const controller = new AbortController();
    const names = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
    let cards = $state.raw<Card[]>();
    let failed = $state(false);
    let pending = $state('');
    let query = $state('');
    const tags = $derived(connection.settings && libraryTags(connection.settings, cards ?? []));
    let view = $state.raw<TagView>();
    let favourites = $state(false);
    let sort = $state('recent');
    let list = $state.raw<VListHandle>();

    // Reset on a new search or ordering, but keep the reader's place when starring a row.
    $effect(() => {
        void query;
        void favourites;
        void connection.settings;
        void sort;
        list?.scrollTo(0);
    });

    function thumbnail(card: Card) {
        return '/thumbnail?type=avatar&file=' + encodeURIComponent(card.avatar) + '&t=' + card.date_added;
    }

    function favourite({ fav }: Card) {
        return fav === true || fav === 'true' || fav === 1;
    }

    const results = $derived.by(() => {
        const search = query.trim().toLowerCase();
        return (cards ?? [])
            .filter(
                (card) =>
                    (!favourites || favourite(card)) &&
                    (!tags || tags.matches(card.avatar)) &&
                    (card.name.toLowerCase().includes(search) || card.avatar.toLowerCase().includes(search)),
            )
            .sort((a, b) => {
                const byName = names.compare(a.name, b.name) || names.compare(a.avatar, b.avatar);
                if (sort === 'recent') return b.date_last_chat - a.date_last_chat || byName;
                if (sort === 'updated') return b.date_added - a.date_added || byName;
                return sort === 'reverse' ? -byName : byName;
            });
    });

    async function load() {
        failed = false;
        try {
            cards = await listCharacters(controller.signal);
        } catch {
            failed = true;
        }
    }

    onMount(() => {
        void load();
        return () => controller.abort();
    });

    async function open(card: Card, editing = false) {
        const { avatar } = card;
        pending = avatar;
        try {
            if (editing) {
                const full = await getCharacter(avatar, controller.signal);
                if (!controller.signal.aborted) edit(full);
                return;
            }
            const chats = await searchChats(avatar, '', controller.signal);
            if (controller.signal.aborted) return;
            // A card can point at a missing file, or have a generated title before its first chat.
            const chat = chats.find((item) => item.file === card.chat) ?? chats[0];
            openChat(avatar, chat?.file);
        } catch {
            if (!controller.signal.aborted) toast.error('Could not open ' + card.name + '.');
        } finally {
            pending = '';
        }
    }

    async function toggle(card: Card) {
        pending = card.avatar;
        const fav = !favourite(card);
        try {
            await updateCharacter(await getCharacter(card.avatar), { fav });
            cards = cards?.map((item) => (item === card ? { ...item, fav } : item));
        } catch {
            toast.error('Could not update favourites for ' + card.name + '.');
        } finally {
            pending = '';
        }
    }
</script>

<div class="flex h-full flex-col gap-2">
    <div class="flex gap-2">
        <button
            class="flex min-h-12 min-w-0 flex-1 items-center gap-2 rounded-xl border border-edge px-2 text-left hover:bg-ink/5"
            aria-label="Your personas"
            onclick={showPersonas}
            disabled={busy || !!pending || !connection.ready}
        >
            <Portrait
                src={portrait(connection.userAvatar, true)}
                name={string(connection.settings?.username)}
                size="size-7"
            />
            <span class="min-w-0 py-1">
                <span class="block text-sm font-medium">Your personas</span>
                <span class="block text-sm wrap-anywhere text-soft">{string(connection.settings?.username)}</span>
            </span>
        </button>
        <button
            class="flex min-h-12 shrink-0 items-center gap-2 rounded-xl border border-edge px-3 font-medium hover:bg-ink/5"
            onclick={showGroups}
            disabled={busy || !!pending || !connection.ready}
        >
            <Users size={18} /> Groups
        </button>
    </div>
    {#if connection.settings?.power_user?.hotswap_enabled !== false && !query && !favourites}
        <FavouriteShortcuts
            items={results
                .filter(favourite)
                .slice(0, 25)
                .map((card) => ({ name: card.name, src: thumbnail(card), open: () => open(card) }))}
            disabled={busy || !!pending}
        />
    {/if}
    <div class="flex items-center gap-1">
        <label class="relative min-w-0 grow">
            <Search class="absolute top-1/2 left-3 -translate-y-1/2 text-soft" size={17} />
            <input
                type="search"
                class="field mt-0 pl-10 text-base sm:text-sm"
                aria-label="Search characters"
                placeholder="Search characters"
                bind:value={query}
            />
        </label>
        <button
            class="drawer-action shrink-0 sm:size-10"
            aria-label="Import characters"
            title="Import characters"
            disabled={busy || !!pending}
            onclick={showImport}
        >
            <FileUp size={18} />
        </button>
        <button
            class="drawer-action shrink-0 text-accent sm:size-10"
            aria-label="New character"
            title="New character"
            disabled={busy || !!pending}
            onclick={() => edit(null)}
        >
            <Plus size={20} />
        </button>
    </div>
    <div class="flex items-center gap-1">
        <button
            class="h-11 min-w-11 rounded-lg px-2 text-sm text-soft hover:bg-ink/6 aria-pressed:bg-accent/12 aria-pressed:text-accent sm:h-9"
            aria-pressed={!favourites}
            onclick={() => (favourites = false)}
        >
            All
        </button>
        <button
            class="drawer-action aria-pressed:bg-accent/12 aria-pressed:text-accent sm:size-9"
            aria-label="Favourites"
            title="Favourites"
            aria-pressed={favourites}
            onclick={() => (favourites = !favourites)}
        >
            <Star size={18} fill={favourites ? 'currentColor' : 'none'} />
        </button>
        <label class="ml-auto flex items-center gap-1.5 rounded-lg px-1 text-sm text-soft hover:bg-ink/6">
            <ArrowDownWideNarrow size={16} />
            <select class="h-11 cursor-pointer sm:h-9" aria-label="Sort characters" bind:value={sort}>
                <option value="recent">Recent</option>
                <option value="name">Name A–Z</option>
                <option value="reverse">Name Z–A</option>
                <option value="updated">Updated</option>
            </select>
        </label>
    </div>
    {#if tags}
        <div class="flex items-center justify-between gap-1 border-b border-edge pb-2 text-sm">
            <button
                class={[
                    'flex min-h-11 items-center gap-1.5 rounded-lg px-2 hover:bg-ink/6 sm:min-h-9',
                    tags.active.length ? 'bg-accent/12 text-accent' : 'text-soft',
                ]}
                aria-label="Filter tags"
                disabled={!cards}
                onclick={() => (view = 'filter')}
            >
                <ListFilter size={17} /> Filter tags {#if tags.active.length}({tags.active.length}){/if}
            </button>
            <button
                class="flex min-h-11 items-center gap-1.5 rounded-lg px-2 text-soft hover:bg-ink/6 sm:min-h-9"
                onclick={() => (view = 'manage')}
            >
                <Tags size={16} /> Manage tags
            </button>
        </div>
        {#if tags.active.length || tags.closed.length}
            <button class="truncate px-2 text-left text-xs text-soft" onclick={() => (view = 'filter')}>
                {tags.active.map((tag) => (tags.filters[tag.id] === 1 ? '+ ' : '− ') + tag.name).join(' · ')}
                {#if tags.closed.length}{tags.active.length ? ' · ' : ''}Closed folders hidden{/if}
            </button>
        {/if}
        {#if connection.stale && !view}
            <p class="px-2 text-sm text-accent" role="alert">
                {connection.dirty
                    ? 'Settings changed in another tab. Check your unsaved edits in API connections.'
                    : 'Settings changed in another tab.'}
            </p>
            {#if !connection.dirty}
                <button class="primary" disabled={!!connection.loading} onclick={() => connection.load()}>
                    Reload settings
                </button>
            {/if}
        {/if}
        {#if view}
            <TagDialog {connection} {view} source={tags} close={() => (view = undefined)} />
        {/if}
    {:else if !connection.loading}
        <p role="alert" class="px-2 text-sm text-soft">Could not load tags.</p>
        {#if !connection.ready}<button class="primary" onclick={() => connection.load()}>Retry settings</button>{/if}
    {/if}
    {#if failed}
        <p role="alert" class="p-3 text-soft">Could not load characters.</p>
        <button class="primary" onclick={load}>Try again</button>
    {:else if !cards}
        <p role="status" class="p-3 text-soft">Loading characters…</p>
    {:else if !results.length}
        <p role="status" class="p-3 text-soft">
            {#if !cards.length}
                Create a character with + or import a card.
            {:else if tags?.active.length || tags?.closed.length}
                No matching characters. Check your tag filters and closed folders.
            {:else if query.trim()}
                No matching characters.
            {:else}
                Select the star beside a character to add a favourite.
            {/if}
        </p>
    {:else}
        <VList bind:this={list} data={results} getKey={(card) => card.avatar} class="min-h-0 flex-1 overscroll-contain">
            {#snippet children(card)}
                {const active = $derived(current === card.avatar)}
                {const starred = $derived(favourite(card))}
                {const filename = $derived(fileLabel(card.avatar))}
                <div class={['rounded-xl hover:bg-ink/6', active && 'bg-accent/10']}>
                    <div class="flex items-center">
                        <button
                            class="flex min-w-0 flex-1 items-center gap-3 rounded-xl px-2 py-3 text-left focus-visible:-outline-offset-2"
                            aria-label={card.name}
                            aria-current={active}
                            title={card.avatar}
                            disabled={busy || !!pending}
                            onclick={() => open(card)}
                        >
                            <Portrait src={thumbnail(card)} name={card.name} size="size-11" />
                            <span class="min-w-0">
                                <span class={['block truncate font-semibold', active && 'text-accent']}>
                                    {card.name}
                                </span>
                                <span class="block truncate text-[13px] text-soft">
                                    {#if pending === card.avatar}
                                        Please wait…
                                    {:else if filename !== card.name}
                                        {filename}
                                    {:else if card.date_last_chat}
                                        Last chat {new Date(card.date_last_chat).toLocaleDateString()}
                                    {:else}
                                        Start a new chat
                                    {/if}
                                </span>
                            </span>
                        </button>
                        <button
                            class="drawer-action shrink-0"
                            aria-label={'Edit ' + card.name}
                            title="Edit character"
                            disabled={busy || !!pending}
                            onclick={() => open(card, true)}
                        >
                            <Pencil size={17} />
                        </button>
                        <button
                            class="grid size-11 shrink-0 place-items-center rounded-lg text-soft/60 hover:text-accent focus-visible:-outline-offset-2 aria-pressed:text-accent"
                            aria-label={'Favourite ' + card.name}
                            aria-pressed={starred}
                            title={starred ? 'Remove from favourites' : 'Add to favourites'}
                            disabled={busy || !!pending}
                            onclick={() => toggle(card)}
                        >
                            <Star size={17} fill={starred ? 'currentColor' : 'none'} />
                        </button>
                    </div>
                    {#if tags}
                        {const badges = $derived(tags.badges(card.avatar))}
                        <button
                            class="-mt-2 flex min-h-10 w-full items-center gap-1 overflow-hidden rounded-lg pr-2 pb-1 pl-16 text-xs text-soft hover:text-accent focus-visible:-outline-offset-2"
                            aria-label={'Edit tags for ' + card.name}
                            disabled={busy || !!pending}
                            onclick={() => (view = card)}
                        >
                            {#each badges.slice(0, 2) as { tag }, index (index)}
                                <TagBadge {tag} />
                            {:else}
                                <Tags size={14} /> Add tags
                            {/each}
                            {#if badges.length > 2}<span>+{badges.length - 2}</span>{/if}
                        </button>
                    {/if}
                </div>
            {/snippet}
        </VList>
    {/if}
</div>
