<script lang="ts">
    import ArrowDownWideNarrow from '@lucide/svelte/icons/arrow-down-wide-narrow';
    import History from '@lucide/svelte/icons/history';
    import Search from '@lucide/svelte/icons/search';
    import Star from '@lucide/svelte/icons/star';
    import { onMount } from 'svelte';
    import { toast } from 'svelte-sonner';
    import { VList, type VListHandle } from 'virtua/svelte';
    import { getCharacter, listCharacters, updateCharacter } from './characters.ts';
    import { searchChats } from './chat-files.ts';
    import { ownerName } from './chat.ts';
    import Portrait from './Portrait.svelte';

    let {
        current,
        openChat,
        showBackups,
        busy,
    }: {
        current?: string;
        showBackups: (avatar: string) => void;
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
    let favourites = $state(false);
    let sort = $state('recent');
    let list = $state.raw<VListHandle>();

    // Reset on a new search or ordering, but keep the reader's place when starring a row.
    $effect(() => {
        void query;
        void favourites;
        void sort;
        list?.scrollTo(0);
    });

    function favourite({ fav }: Card) {
        return fav === true || fav === 'true' || fav === 1;
    }

    const results = $derived.by(() => {
        const search = query.trim().toLowerCase();
        return (cards ?? [])
            .filter(
                (card) =>
                    (!favourites || favourite(card)) &&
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

    async function open(card: Card) {
        const { avatar } = card;
        pending = avatar;
        try {
            const chats = await searchChats(avatar, '', controller.signal);
            if (controller.signal.aborted) return;
            // A card can point at a missing file, or have a generated title before its first chat.
            const chat = chats.find((item) => item.file === card.chat) ?? chats[0];
            openChat(avatar, chat?.file);
        } catch {
            if (!controller.signal.aborted) toast.error('Could not load chats for ' + card.name + '.');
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
    <label class="relative">
        <Search class="absolute top-1/2 left-3 -translate-y-1/2 text-soft" size={17} />
        <input
            type="search"
            class="field mt-0 pl-10 text-base sm:text-sm"
            aria-label="Search characters"
            placeholder="Search characters"
            bind:value={query}
        />
    </label>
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
    {#if failed}
        <p role="alert" class="p-3 text-soft">Could not load characters.</p>
        <button class="primary" onclick={load}>Try again</button>
    {:else if !cards}
        <p role="status" class="p-3 text-soft">Loading characters…</p>
    {:else if !results.length}
        <p role="status" class="p-3 text-soft">
            {#if !cards.length}
                Import a character in the current interface to get started.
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
                {const filename = $derived(ownerName(card.avatar))}
                <div class={['flex items-center rounded-xl hover:bg-ink/6', active && 'bg-accent/10']}>
                    <button
                        class="flex min-w-0 flex-1 items-center gap-3 rounded-xl px-2 py-3 text-left focus-visible:-outline-offset-2"
                        aria-label={card.name}
                        aria-current={active}
                        title={card.avatar}
                        disabled={busy || !!pending}
                        onclick={() => open(card)}
                    >
                        <Portrait
                            src={'/thumbnail?type=avatar&file=' + encodeURIComponent(card.avatar)}
                            name={card.name}
                            size="size-11"
                        />
                        <span class="min-w-0">
                            <span class={['block truncate font-semibold', active && 'text-accent']}>{card.name}</span>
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
                        aria-label={'Restore backup for ' + card.name}
                        title="Restore backup"
                        disabled={busy || !!pending}
                        onclick={() => showBackups(card.avatar)}
                    >
                        <History size={17} />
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
            {/snippet}
        </VList>
    {/if}
</div>
