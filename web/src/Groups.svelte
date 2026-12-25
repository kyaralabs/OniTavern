<script lang="ts">
    import ListFilter from '@lucide/svelte/icons/list-filter';
    import Pencil from '@lucide/svelte/icons/pencil';
    import Plus from '@lucide/svelte/icons/plus';
    import Star from '@lucide/svelte/icons/star';
    import Tags from '@lucide/svelte/icons/tags';
    import X from '@lucide/svelte/icons/x';
    import { Dialog } from 'bits-ui';
    import { onMount, untrack } from 'svelte';
    import { toast } from 'svelte-sonner';
    import { VList } from 'virtua/svelte';
    import { listCharacters, type Character } from './characters.ts';
    import { hasUnsavedChats, type ChatSession } from './chat-session.svelte.ts';
    import type { Target } from './chat.ts';
    import type { Connection } from './connection.svelte.ts';
    import { deleteGroup, enabled, groupName, groupPhoto, listGroups, type Cards, type Group } from './groups.ts';
    import { libraryTags, type TagView } from './tags.ts';
    import GroupEditor from './GroupEditor.svelte';
    import FavouriteShortcuts from './FavouriteShortcuts.svelte';
    import Portrait from './Portrait.svelte';
    import TagBadge from './TagBadge.svelte';
    import TagDialog from './TagDialog.svelte';

    let {
        connection,
        current,
        session,
        editId,
        close,
        openChat,
        changed,
        editCard,
    }: {
        connection: Connection;
        current?: Target;
        session?: Promise<ChatSession>;
        editId?: string;
        close: () => void;
        openChat: (id: string, file?: string) => void;
        changed: (id: string, deleted?: boolean) => void;
        editCard: (card: Character) => void;
    } = $props();

    const opened = untrack(() => session);
    const controller = new AbortController();
    let groups = $state.raw<Group[]>();
    let cards = $state.raw<Cards>([]);
    let editing = $state.raw<Group | null>();
    let editor = $state<ReturnType<typeof GroupEditor>>();
    let query = $state('');
    let favourites = $state(false);
    let view = $state.raw<TagView>();
    let busy = $state(false);
    let error = $state('');
    const tags = $derived(
        connection.settings &&
            libraryTags(
                connection.settings,
                (groups ?? []).map(({ id }) => ({ avatar: String(id) })),
            ),
    );
    const names = $derived(new Map(cards.map(({ avatar, name }) => [avatar, name])));
    const results = $derived.by(() => {
        const term = query.trim().toLowerCase();
        return (groups ?? []).filter(
            (group) =>
                (!favourites || enabled(group.fav)) &&
                (!tags || tags.matches(String(group.id))) &&
                (!term ||
                    groupName(group).toLowerCase().includes(term) ||
                    group.members?.some((avatar) => (names.get(avatar) ?? avatar).toLowerCase().includes(term))),
        );
    });

    onMount(() => {
        const { signal } = controller;
        async function load() {
            try {
                cards = await listCharacters(signal);
                groups = (await listGroups(signal, cards)).sort(
                    (a, b) =>
                        (b.date_last_chat ?? 0) - (a.date_last_chat ?? 0) || groupName(a).localeCompare(groupName(b)),
                );
                if (editId !== undefined) {
                    editing = groups.find((group) => String(group.id) === editId);
                    if (!editing) error = 'Could not find or read the group.';
                }
            } catch {
                error = 'Could not load groups. Reopen this panel to try again.';
            }
        }
        void load();
        return () => controller.abort();
    });

    function cancel() {
        if (busy || editor?.back()) return;
        if (editing === undefined || editId !== undefined) close();
        else editing = undefined;
    }

    async function open(group: Group) {
        busy = true;
        try {
            const chats = group.chats ?? [];
            const selected = chats.find((id) => String(id) === String(group.chat_id)) ?? chats[0];
            let file: string | undefined = selected?.toString();
            // A new group reserves its first ID before it has a chat. Older groups
            // without a chat list also report zero bytes, even if a file exists.
            if (file && chats.length === 1 && group.chat_size === 0) {
                const { missingGroupChat } = await import('./group-files.ts');
                if (await missingGroupChat(file)) file = undefined;
            }
            if (controller.signal.aborted) return;
            if (opened !== session) {
                error = 'The active chat changed. Reopen this panel before switching groups.';
                return;
            }
            close();
            openChat(String(group.id), file);
        } catch {
            toast.error('Could not open ' + groupName(group) + '.');
        } finally {
            busy = false;
        }
    }

    function saved(group: Group) {
        const id = String(group.id);
        changed(id);
        close();
        if (!editing) openChat(id);
    }

    async function remove(group: Group) {
        const id = String(group.id);
        const chat = id === current?.group ? await opened : undefined;
        if (
            opened !== session ||
            chat?.pending ||
            chat?.saveError ||
            chat?.draft ||
            chat?.files.length ||
            group.chats?.some((file) => hasUnsavedChats({ group: id, file: String(file) }))
        ) {
            throw new Error('Save any pending changes and clear the draft before deleting this group.');
        }
        await deleteGroup(group);
        if (tags?.data.tag_map[id]) {
            const { settings, data } = tags;
            const tag_map = { ...data.tag_map };
            delete tag_map[id];
            if (!(await connection.saveTags(settings, { ...data, tag_map }))) {
                toast.warning('Group deleted. Clean up unused assignments in Manage tags.');
            }
        }
        changed(id, true);
        close();
    }
</script>

<svelte:window
    onbeforeunload={(event) => {
        if (busy || editing !== undefined) event.preventDefault();
    }}
/>

<Dialog.Root
    open
    onOpenChange={(open) => {
        if (!open) cancel();
    }}
>
    <Dialog.Portal>
        <Dialog.Overlay class="fixed inset-0 z-30 bg-black/55" />
        <Dialog.Content
            class="fixed top-1/2 left-1/2 z-30 flex max-h-[92dvh] w-[min(31rem,94vw)] -translate-1/2 flex-col overflow-hidden rounded-2xl border border-edge bg-glass text-sm shadow-xl backdrop-blur-md"
            onInteractOutside={(event) => {
                if (busy || editing !== undefined) event.preventDefault();
            }}
            onEscapeKeydown={(event) => {
                if (busy || editing !== undefined) {
                    event.preventDefault();
                    cancel();
                }
            }}
        >
            <div class="mx-5 flex min-h-14 shrink-0 items-center gap-2 border-b border-edge">
                <Dialog.Title class="grow text-base font-semibold">
                    {editing === undefined ? 'Groups' : editing ? 'Edit group' : 'New group'}
                </Dialog.Title>
                <button class="drawer-action -mr-2" aria-label="Close groups" disabled={busy} onclick={cancel}>
                    <X size={19} />
                </button>
            </div>
            <Dialog.Description class="sr-only">
                Choose a group chat or edit its members and reply order.
            </Dialog.Description>
            {#if error}
                <p class="p-5 text-accent" role="alert">{error}</p>
            {:else if !groups}
                <p class="p-5" role="status">Loading groups…</p>
            {:else if editing !== undefined}
                <GroupEditor
                    bind:this={editor}
                    group={editing ?? undefined}
                    {cards}
                    {names}
                    {saved}
                    {remove}
                    {editCard}
                    {close}
                    {cancel}
                    bind:busy
                />
            {:else}
                <div class="mx-4 my-3 flex items-center gap-1">
                    <input
                        type="search"
                        class="field mt-0 min-w-0 flex-1 text-base sm:text-sm"
                        aria-label="Search groups"
                        placeholder="Search groups"
                        bind:value={query}
                    />
                    <button
                        class="drawer-action shrink-0 aria-pressed:text-accent"
                        aria-label="Favourite groups"
                        title="Favourite groups"
                        aria-pressed={favourites}
                        onclick={() => (favourites = !favourites)}
                    >
                        <Star size={17} fill={favourites ? 'currentColor' : 'none'} />
                    </button>
                    {#if tags}
                        <button
                            class="drawer-action shrink-0 aria-pressed:text-accent"
                            aria-label="Filter groups by tag"
                            disabled={busy}
                            title="Filter groups by tag"
                            aria-pressed={!!(tags.active.length || tags.closed.length)}
                            onclick={() => (view = 'filter')}
                        >
                            <ListFilter size={18} />
                        </button>
                    {/if}
                </div>
                {#if connection.settings?.power_user?.hotswap_enabled !== false && !query && !favourites}
                    <FavouriteShortcuts
                        items={results
                            .filter((group) => enabled(group.fav))
                            .slice(0, 25)
                            .map((group) => ({
                                name: groupName(group),
                                src: groupPhoto(group.avatar_url),
                                open: () => open(group),
                            }))}
                        disabled={busy}
                    />
                {/if}
                {#if results.length}
                    <VList
                        data={results}
                        getKey={(group) => String(group.id)}
                        class="min-h-16 shrink"
                        style={'height:' + Math.min(results.length * 76, 360) + 'px'}
                    >
                        {#snippet children(group)}
                            {const id = $derived(String(group.id))}
                            {const name = $derived(groupName(group))}
                            {const badges = $derived(tags?.badges(id) ?? [])}
                            <div
                                class={[
                                    'mx-3 flex items-center rounded-xl pr-1 hover:bg-ink/6',
                                    current?.group === id && 'bg-accent/10',
                                ]}
                            >
                                <button
                                    class="flex min-w-0 flex-1 items-center gap-3 rounded-xl px-2 py-3 text-left focus-visible:-outline-offset-2"
                                    aria-label={name}
                                    aria-current={current?.group === id}
                                    disabled={busy}
                                    onclick={() => open(group)}
                                >
                                    <Portrait src={groupPhoto(group.avatar_url)} name="Group chat" size="size-11" />
                                    <span class="min-w-0">
                                        <span class="flex items-center gap-2 font-semibold">
                                            <span class="truncate">{name}</span>
                                            {#if enabled(group.fav)}
                                                <Star size={13} class="shrink-0 text-accent" fill="currentColor" />
                                            {/if}
                                        </span>
                                        <span class="block truncate text-[13px] text-soft">
                                            {group.members?.map((avatar) => names.get(avatar) ?? avatar).join(', ') ||
                                                'No members'}
                                        </span>
                                        {#if badges.length}
                                            <span class="mt-1 flex gap-1 overflow-hidden">
                                                {#each badges.slice(0, 2) as { tag } (tag.id)}
                                                    <TagBadge {tag} />
                                                {/each}
                                            </span>
                                        {/if}
                                    </span>
                                </button>
                                {#if tags}
                                    <button
                                        class="drawer-action shrink-0"
                                        aria-label={'Tags for ' + name}
                                        title="Edit tags"
                                        disabled={busy}
                                        onclick={() => (view = { avatar: id, name })}
                                    >
                                        <Tags size={16} />
                                    </button>
                                {/if}
                                <button
                                    class="drawer-action shrink-0"
                                    aria-label={'Edit ' + name}
                                    title="Edit group"
                                    disabled={busy}
                                    onclick={() => (editing = group)}
                                >
                                    <Pencil size={17} />
                                </button>
                            </div>
                        {/snippet}
                    </VList>
                {:else}
                    <p class="px-5 py-4 text-soft" role="status">
                        {groups.length
                            ? 'No matching groups. Check your search and filters.'
                            : 'Create a group to chat with several characters.'}
                    </p>
                {/if}
                <div class="mt-2 flex justify-end border-t border-edge px-5 py-3">
                    <button class="primary" disabled={busy} onclick={() => (editing = null)}>
                        <Plus size={17} /> New group
                    </button>
                </div>
                {#if tags && view}
                    <TagDialog {connection} {view} source={tags} close={() => (view = undefined)} />
                {/if}
            {/if}
        </Dialog.Content>
    </Dialog.Portal>
</Dialog.Root>
