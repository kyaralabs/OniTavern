<script lang="ts">
    import ArrowLeft from '@lucide/svelte/icons/arrow-left';
    import ListOrdered from '@lucide/svelte/icons/list-ordered';
    import Plus from '@lucide/svelte/icons/plus';
    import { tick, type Snippet } from 'svelte';
    import { toast } from 'svelte-sonner';
    import { VList, type VListHandle } from 'virtua/svelte';
    import type { Connection } from './connection.svelte.ts';
    import { string, type Fields } from './fields.ts';
    import {
        deleteEntry,
        duplicateEntry,
        editEntry,
        entryById,
        moveEntry,
        newEntry,
        reorderEntries,
        type LoreBook,
    } from './lore-entries.ts';
    import { loadBook, saveBook, type OpenBook } from './lore-files.ts';
    import LoreEntry from './LoreEntry.svelte';
    import WritingGroup from './WritingGroup.svelte';

    let {
        connection,
        book,
        working,
        change,
        show,
        children,
    }: {
        connection: Connection;
        book: OpenBook;
        working: boolean;
        change: (action: (names: string[]) => Promise<void>) => Promise<void>;
        show: (book: OpenBook) => void;
        children: Snippet;
    } = $props();

    let draft = $state.raw<Fields>();
    let original = $state.raw<Fields>();
    let baseline = '';
    let copied = $state.raw<Fields>();
    let destination = $state('');
    let position = $state(1);
    let query = $state('');
    let sort = $state('custom');
    let tools = $state(false);
    let start = $state(100);
    let step = $state(1);
    let ascending = $state(false);
    let list = $state.raw<VListHandle>();
    let back = $state<HTMLButtonElement>();
    const others = $derived(connection.worldNames.filter((name) => name !== book.name));
    const entries = $derived(Object.values(book.data.entries));
    const manual = $derived([...entries].sort(compare('custom')));
    const sorted = $derived(sort === 'custom' ? manual : [...entries].sort(compare(sort)));
    const results = $derived.by(() => {
        const term = query.trim().toLowerCase();
        if (!term) return sorted;
        return sorted.filter((item) =>
            [item.uid, item.comment, item.key, item.keysecondary, item.content, item.group, item.automationId]
                .join(' ')
                .toLowerCase()
                .includes(term),
        );
    });

    function title(entry: Fields) {
        return string(entry.comment) || (Array.isArray(entry.key) && entry.key.join(', ')) || 'Entry ' + entry.uid;
    }

    function compare(sort: string) {
        const field = sort.replace(/^-/, '');
        function value(entry: Fields) {
            if (field === 'priority') return entry.disable ? 2 : entry.constant ? 0 : 1;
            if (field === 'custom') return Number(entry.displayIndex ?? entry.uid);
            if (field === 'content') return string(entry.content).length;
            return Number(entry[field] ?? (field === 'depth' ? 4 : 100));
        }
        return (a: Fields, b: Fields) => {
            const difference =
                field === 'comment' ? string(a.comment).localeCompare(string(b.comment)) : value(a) - value(b);
            return (
                (sort.startsWith('-') ? -difference : difference) ||
                Number(b.order ?? 100) - Number(a.order ?? 100) ||
                Number(a.uid) - Number(b.uid)
            );
        };
    }

    export function dirty() {
        return !!draft && JSON.stringify(draft) !== baseline;
    }

    export function canClose() {
        return !dirty() || confirm('Discard unsaved entry changes?');
    }

    async function edit(item?: Fields) {
        original = item;
        draft = item ?? newEntry(book.data);
        baseline = JSON.stringify(draft);
        position = item ? manual.indexOf(item) + 1 : 1;
        destination = '';
        tools = false;
        await tick();
        back?.focus();
    }

    async function finish(uid: unknown) {
        draft = original = copied = undefined;
        await tick();
        const index = results.findIndex((item) => item.uid === uid);
        if (index >= 0) list?.scrollToIndex(index, { align: 'center' });
    }

    function update(mutator: (data: LoreBook) => void, uid?: unknown) {
        void change(async () => {
            const data = structuredClone(book.data);
            mutator(data);
            show(await saveBook(book.name, data));
            if (draft) {
                if (!original) query = '';
                await finish(uid);
            }
            tools = false;
            toast.success('Lorebook saved.');
        });
    }

    function save(event: SubmitEvent, item: Fields) {
        event.preventDefault();
        update((data) => editEntry(data, item), item.uid);
    }

    function reorder(item: Fields) {
        const order = manual.filter((row) => row !== item);
        order.splice(position - 1, 0, item);
        sort = 'custom';
        query = '';
        update((data) => reorderEntries(data, order), item.uid);
    }

    function transfer(item: Fields, move: boolean) {
        void change(async (names) => {
            if (!names.includes(destination)) throw new Error('The destination book is missing. Refresh the list.');
            const target = await loadBook(destination);
            const copy = copied ?? moveEntry(target.data, item);
            if (!copied) {
                editEntry(target.data, copy);
                await saveBook(target.name, target.data);
            } else if (JSON.stringify(entryById(target.data, copy.uid)) !== JSON.stringify(copy)) {
                throw new Error('The copy changed. Check both books before removing the original.');
            }
            if (move) {
                const data = structuredClone(book.data);
                deleteEntry(data, item);
                try {
                    show(await saveBook(book.name, data));
                } catch {
                    copied = copy;
                    return;
                }
            }
            await finish(item.uid);
            toast.success((move ? 'Moved to ' : 'Copied to ') + target.name + '.');
        });
    }

    function fill() {
        update((data) => {
            for (const item of Object.values(data.entries)) {
                if (!item.comment && Array.isArray(item.key) && item.key.length)
                    editEntry(data, { ...item, comment: item.key.join(', ').slice(0, 100) });
            }
        });
    }

    function applyOrder(event: SubmitEvent) {
        event.preventDefault();
        const minimum = (sorted.length - 1) * step;
        const warning =
            !ascending && start < minimum
                ? '\n\nValues below zero become zero. To keep every entry in order, start at ' + minimum + ' or higher.'
                : '';
        if (!confirm('Replace the prompt order of all ' + sorted.length + ' entries?' + warning)) return;
        update((data) =>
            sorted.forEach((item, index) =>
                editEntry(data, { ...item, order: Math.max(0, start + (ascending ? 1 : -1) * index * step) }),
            ),
        );
    }
</script>

{#if copied && original}
    {const source = $derived(original)}
    <p class="my-3 wrap-anywhere" role="alert">
        Copied “{title(source)}” to {destination}. Could not confirm removal from {book.name}.
    </p>
    <button class="primary w-full" disabled={working} onclick={() => transfer(source, true)}>Retry removal</button>
    <button class="chat-option justify-center" disabled={working} onclick={() => finish(source.uid)}>
        Back to entries
    </button>
{:else if draft}
    {const item = $derived(draft)}
    <form class="flex h-full flex-col" onsubmit={(event) => save(event, item)}>
        <div class="min-h-24 flex-1 overflow-y-auto overscroll-contain">
            <button
                type="button"
                class="chat-option text-soft"
                bind:this={back}
                disabled={working}
                onclick={() => canClose() && finish(item.uid)}
            >
                <ArrowLeft size={16} class="shrink-0" /><span class="truncate">{book.name}</span>
            </button>
            <LoreEntry {connection} entry={item} change={(patch) => (draft = { ...item, ...patch })} busy={working} />
            {#if original}
                {const source = $derived(original)}
                <WritingGroup title="Organize entry" hint="Reorder, duplicate, move or delete">
                    {#if dirty()}<p class="text-sm text-soft">Save your changes before organizing this entry.</p>{/if}
                    <fieldset disabled={working || dirty()} class="min-w-0 space-y-3 text-sm disabled:opacity-50">
                        {#if entries.length > 1}
                            <label class="flex items-center gap-2">
                                List position
                                <input
                                    type="number"
                                    class="field mt-0 w-20"
                                    min={1}
                                    max={entries.length}
                                    bind:value={position}
                                />
                                of {entries.length}
                            </label>
                            <button
                                type="button"
                                class="chat-option justify-center border border-edge"
                                disabled={
                                    !Number.isInteger(position) ||
                                    position < 1 ||
                                    position > entries.length ||
                                    position === manual.indexOf(source) + 1
                                }
                                onclick={() => reorder(source)}
                            >
                                Change position
                            </button>
                        {/if}
                        <button
                            type="button"
                            class="chat-option justify-center border border-edge"
                            onclick={() => update((data) => editEntry(data, duplicateEntry(data, source)), source.uid)}
                        >
                            Duplicate entry
                        </button>
                        {#if others.length}
                            <label class="block">
                                Another lorebook
                                <select class="field" bind:value={destination}>
                                    <option value="">Choose a book</option>
                                    {#each others as name (name)}<option value={name}>{name}</option>{/each}
                                </select>
                            </label>
                            <div class="flex gap-2">
                                <button
                                    type="button"
                                    class="chat-option justify-center border border-edge"
                                    disabled={!destination}
                                    onclick={() => transfer(source, false)}
                                >
                                    Copy
                                </button>
                                <button
                                    type="button"
                                    class="chat-option justify-center border border-edge"
                                    disabled={!destination}
                                    onclick={() => transfer(source, true)}
                                >
                                    Move
                                </button>
                            </div>
                        {/if}
                        <button
                            type="button"
                            class="chat-option justify-center text-accent"
                            onclick={() =>
                                confirm('Delete “' + title(source) + '”?') &&
                                update((data) => deleteEntry(data, source))
                            }
                        >
                            Delete entry
                        </button>
                    </fieldset>
                </WritingGroup>
            {/if}
        </div>
        <div class="flex gap-2 border-t border-edge pt-2">
            <button
                type="button"
                class="chat-option w-auto text-soft"
                disabled={working}
                onclick={() => finish(item.uid)}
            >
                Cancel
            </button>
            <button class="primary grow" disabled={working || (!!original && !dirty())}>Save entry</button>
        </div>
    </form>
{:else}
    <div class="flex h-full flex-col gap-2">
        {@render children()}
        <div class="flex items-center gap-2">
            <input
                class="field mt-0 min-w-0"
                type="search"
                aria-label="Search entries"
                placeholder="Search entries"
                bind:value={query}
            />
            <button class="primary shrink-0 px-3" disabled={working} onclick={() => edit()}>
                <Plus size={16} />Add entry
            </button>
        </div>
        <div class="flex items-center gap-1 border-b border-edge text-sm text-soft">
            <span class="grow">{results.length} {results.length === 1 ? 'entry' : 'entries'}</span>
            <select class="h-11 max-w-[48%] cursor-pointer" aria-label="Sort entries" bind:value={sort}>
                <option value="custom">List position</option>
                <option value="priority">Priority</option>
                {#each
                    [
                        ['comment', 'Name'],
                        ['content', 'Length'],
                        ['depth', 'Depth'],
                        ['order', 'Order'],
                        ['uid', 'ID'],
                        ['probability', 'Chance'],
                    ] as [value, label] (value)
                }
                    <option {value}>{label} ↑</option>
                    <option value={'-' + value}>{label} ↓</option>
                {/each}
            </select>
            <button
                class="drawer-action shrink-0"
                title="Bulk actions"
                aria-label="Bulk actions"
                aria-expanded={tools}
                disabled={working || !entries.length}
                onclick={() => (tools = !tools)}
            >
                <ListOrdered size={17} />
            </button>
        </div>
        {#if tools}
            <form onsubmit={applyOrder}>
                <fieldset disabled={working} class="space-y-2 rounded-xl border border-edge p-3 text-sm">
                    <button type="button" class="chat-option justify-center border border-edge" onclick={fill}>
                        Fill missing names from keys
                    </button>
                    <p class="text-soft">Set prompt order for the full book using this sort.</p>
                    <div class="flex gap-2">
                        <label>Start<input required type="number" min="0" class="field" bind:value={start} /></label>
                        <label>Step<input required type="number" min="1" class="field" bind:value={step} /></label>
                    </div>
                    <label class="flex min-h-9 items-center gap-2">
                        <input type="checkbox" class="accent-accent" bind:checked={ascending} />Ascending order
                    </label>
                    <button class="chat-option justify-center border border-edge">Apply to all entries</button>
                </fieldset>
            </form>
        {/if}
        {#if results.length}
            {#key [sort, query].join(':')}
                <VList
                    bind:this={list}
                    data={results}
                    getKey={(item) => String(item.uid)}
                    class="min-h-24 flex-1 overscroll-contain"
                >
                    {#snippet children(item)}
                        <button
                            class="block w-full min-w-0 rounded-lg px-2 py-3 text-left hover:bg-ink/5"
                            aria-label={'Edit ' + title(item)}
                            disabled={working}
                            onclick={() => edit(item)}
                        >
                            <span class="flex items-baseline gap-2">
                                <span class="grow truncate font-medium">{title(item)}</span>
                                {#if item.disable}
                                    <span class="text-xs text-soft">Off</span>
                                {:else if item.constant}
                                    <span class="text-xs text-accent">Always</span>
                                {/if}
                            </span>
                            <span class="mt-1 line-clamp-2 text-sm wrap-anywhere text-soft">
                                {string(item.content) || 'Empty entry'}
                            </span>
                        </button>
                    {/snippet}
                </VList>
            {/key}
        {:else}
            <p class="p-2 text-sm text-soft" role="status">
                {query ? 'No matching entries.' : 'Add an entry to get started.'}
            </p>
        {/if}
    </div>
{/if}
