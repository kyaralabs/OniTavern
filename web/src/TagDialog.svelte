<script lang="ts">
    import Check from '@lucide/svelte/icons/check';
    import Download from '@lucide/svelte/icons/download';
    import Folder from '@lucide/svelte/icons/folder';
    import FolderClosed from '@lucide/svelte/icons/folder-closed';
    import Pencil from '@lucide/svelte/icons/pencil';
    import Plus from '@lucide/svelte/icons/plus';
    import Settings2 from '@lucide/svelte/icons/settings-2';
    import Upload from '@lucide/svelte/icons/upload';
    import X from '@lucide/svelte/icons/x';
    import { Dialog } from 'bits-ui';
    import { untrack } from 'svelte';
    import { VList } from 'virtua/svelte';
    import { tagDataSchema, type TagData } from '../../shared/contracts/settings.ts';
    import type { Connection } from './connection.svelte.ts';
    import { downloadFile } from './download.ts';
    import { tagImportMode } from './import-tags.ts';
    import { mergeBackup } from './tag-backup.ts';
    import {
        createTag,
        ordered,
        removeTag,
        tagName,
        tagChanges,
        usageCounts,
        type LibraryTags,
        type Tag,
        type TagView,
    } from './tags.ts';
    import TagBadge from './TagBadge.svelte';
    import TagCleanup from './TagCleanup.svelte';
    import TagEditor from './TagEditor.svelte';

    let {
        connection,
        view,
        source,
        close,
    }: {
        connection: Connection;
        view: TagView;
        source: LibraryTags;
        close: () => void;
    } = $props();

    // Capture the exact settings this dialog started from. A reload must invalidate the draft.
    const base = untrack(() => source);
    let data = $state(structuredClone(base.data));
    let filters = $state({ ...base.filters });
    let sort = $state(base.sort);
    let folders = $state(base.folders);
    let importMode = $state(tagImportMode(base.settings));
    let query = $state('');
    let error = $state('');
    let editing = $state.raw<Tag>();
    let options = $state(false);
    let pruning = $state(false);
    let importing = $state(false);
    let backup = $state.raw<TagData>();
    let overwrite = $state(false);
    const stale = $derived(connection.stale || connection.settings !== base.settings);
    const busy = $derived(!!connection.pending || importing);
    const avatar = $derived(typeof view === 'object' && view.avatar);
    const counts = $derived(usageCounts(data));
    const list = $derived(ordered(data.tags, sort, counts));
    const term = $derived(tagName(query));
    const results = $derived(
        list.filter((tag) => (view !== 'filter' || Object.hasOwn(filters, tag.id)) && tagName(tag.name).includes(term)),
    );
    const assigned = $derived(avatar ? (data.tag_map[avatar] ?? []) : []);
    const title = $derived(
        editing
            ? 'Edit tag'
            : view === 'filter'
              ? 'Filter tags'
              : view === 'manage'
                ? 'Manage tags'
                : 'Tags for ' + view.name,
    );

    function action(selected: boolean, excluded: boolean) {
        if (view === 'filter') return selected ? 'Exclude' : excluded ? 'Clear' : 'Include';
        if (avatar) return selected ? 'Remove' : 'Assign';
        return 'Edit';
    }

    function toggle(tag: Tag) {
        if (avatar) {
            data.tag_map[avatar] = assigned.includes(tag.id)
                ? assigned.filter((id) => id !== tag.id)
                : [...assigned, tag.id];
        } else if (view === 'filter') {
            const state = filters[tag.id];
            filters[tag.id] = state === 1 ? -1 : state === -1 ? 0 : 1;
        } else {
            editing = tag;
        }
        error = '';
    }

    function add(event: SubmitEvent) {
        event.preventDefault();
        if (!term) return;
        if (list.some((item) => tagName(item.name) === term)) {
            error = 'A tag with this name already exists.';
            return;
        }
        const order = data.tags.reduce((max, tag) => Math.max(max, tag.sort_order ?? 0), 0);
        const tag = createTag(query.trim(), order + 1);
        data.tags.push(tag);
        if (avatar) toggle(tag);
        query = error = '';
    }

    function edit(tag: Tag, position?: number) {
        if (position) {
            const reordered = list.filter((item) => item.id !== tag.id);
            reordered.splice(position - 1, 0, tag);
            reordered.forEach((item, index) => (item.sort_order = index + 1));
            sort = 'manual';
        }
        data.tags = data.tags.map((item) => (item.id === tag.id ? tag : item));
        editing = undefined;
        query = '';
    }

    async function save() {
        if (busy || stale) return;
        const preferences = {
            ...(sort !== base.sort && { tag_sort_mode: sort }),
            ...(folders !== base.folders && { bogus_folders: folders }),
            ...(importMode !== tagImportMode(base.settings) && { tag_import_setting: importMode }),
        };
        error = '';
        const saved = await connection.saveTags(
            base.settings,
            tagChanges(base, data, filters),
            Object.keys(preferences).length ? preferences : undefined,
        );
        if (saved) close();
        else error = 'Could not save tags. Your changes are still here.';
    }

    function download() {
        const file = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
        downloadFile('tags_' + new Date().toISOString().slice(0, 10).replaceAll('-', '') + '.json', file);
    }

    async function readBackup(input: HTMLInputElement) {
        const file = input.files?.[0];
        if (!file) return;
        importing = true;
        error = '';
        try {
            backup = tagDataSchema.parse(JSON.parse(await file.text()));
            overwrite = false;
        } catch {
            error = 'Could not read the backup. Choose a tag backup in JSON format.';
        } finally {
            input.value = '';
            importing = false;
        }
    }

    function restore(copy: TagData) {
        try {
            data = mergeBackup(data, copy, overwrite);
            query = error = '';
            options = false;
        } catch (cause) {
            error = cause instanceof Error ? cause.message : 'Could not merge the tags.';
        }
        backup = undefined;
    }
</script>

<Dialog.Root
    open
    onOpenChange={(open) => {
        if (!open && !busy) close();
    }}
>
    <Dialog.Portal>
        <Dialog.Overlay class="fixed inset-0 z-30 bg-black/55" />
        <Dialog.Content
            class="fixed top-1/2 left-1/2 z-30 flex max-h-[92dvh] w-[min(28rem,94vw)] -translate-1/2 flex-col overflow-y-auto rounded-[15px] border border-edge bg-glass p-4 text-sm shadow-xl backdrop-blur-md sm:p-5"
        >
            <div class="flex items-center justify-between gap-2">
                <Dialog.Title class="grow text-base font-semibold wrap-anywhere">{title}</Dialog.Title>
                {#if view === 'manage' && !editing && !backup && !pruning}
                    <button
                        class="drawer-action aria-pressed:bg-ink/10"
                        aria-label="Tag options"
                        title="Tag options"
                        aria-pressed={options}
                        disabled={busy}
                        onclick={() => (options = !options)}
                    >
                        <Settings2 size={18} />
                    </button>
                {/if}
                <Dialog.Close class="drawer-action -mr-2" aria-label="Close" disabled={busy}>
                    <X size={18} />
                </Dialog.Close>
            </div>
            <Dialog.Description class="mt-1 text-[13px] text-soft">
                {#if view === 'filter'}
                    Tap a tag to include it, exclude it or clear it. Characters must match every included tag.
                {:else if view === 'manage'}
                    Changes apply to characters and groups when you save.
                {:else}
                    Select tags for this character. The card file stays unchanged.
                {/if}
            </Dialog.Description>
            {#if editing}
                <TagEditor
                    tag={editing}
                    {list}
                    {folders}
                    count={counts.get(editing.id) ?? 0}
                    cancel={() => (editing = undefined)}
                    done={edit}
                    remove={(merge) => {
                        if (editing) removeTag(data, editing.id, merge);
                        editing = undefined;
                    }}
                />
            {:else if backup}
                <p class="mt-4">
                    Merge {backup.tags.length} {backup.tags.length === 1 ? 'tag' : 'tags'} and assignments into this
                    list? You can review before saving.
                </p>
                <label class="my-4 flex items-center gap-2">
                    <input type="checkbox" class="size-4 accent-accent" bind:checked={overwrite} /> Use backup settings
                    for matching tags and keep my filters
                </label>
                <div class="flex justify-end gap-4">
                    <button onclick={() => (backup = undefined)}>Cancel</button>
                    <button class="primary" onclick={() => backup && restore(backup)}>Merge backup</button>
                </div>
            {:else if pruning}
                <TagCleanup {data} close={() => (pruning = false)} />
            {:else}
                {#if options}
                    <fieldset disabled={busy} class="mt-2 grid gap-2 rounded-xl bg-ink/5 p-3">
                        <label class="flex items-center justify-between gap-2">
                            Order
                            <select class="field mt-0 w-44" bind:value={sort}>
                                <option value="manual">Manual</option>
                                <option value="alphabetical">Name</option>
                                <option value="by_entries">Most used</option>
                            </select>
                        </label>
                        <label class="flex items-center justify-between gap-2">
                            On import
                            <select class="field mt-0 w-44" bind:value={importMode}>
                                <option value={1}>Ask</option>
                                <option value={2}>No tags</option>
                                <option value={3}>All tags</option>
                                <option value={4}>Existing tags only</option>
                            </select>
                        </label>
                        <label class="flex min-h-9 items-center gap-2">
                            <input type="checkbox" class="size-4 accent-accent" bind:checked={folders} /> Use tags as
                            folders
                        </label>
                        <div class="flex justify-between gap-1">
                            <button class="chat-option" onclick={download}><Download size={16} />Back up</button>
                            <label class="chat-option cursor-pointer focus-within:outline">
                                <Upload size={16} />Restore
                                <input
                                    class="sr-only"
                                    type="file"
                                    accept=".json,application/json"
                                    onchange={(event) => readBackup(event.currentTarget)}
                                />
                            </label>
                        </div>
                        <button
                            class="min-h-10 rounded-lg border border-edge disabled:opacity-50"
                            onclick={() => (pruning = true)}
                        >
                            Clean up tags
                        </button>
                    </fieldset>
                {/if}
                {#if view === 'filter'}
                    <input
                        type="search"
                        class="field mt-3 text-base"
                        aria-label="Search tags"
                        placeholder="Search tags"
                        bind:value={query}
                    />
                {:else}
                    <form class="mt-3 flex items-center gap-2" onsubmit={add}>
                        <input
                            class="field mt-0 min-w-0 text-base"
                            aria-label="New tag"
                            placeholder="Find or create a tag"
                            bind:value={query}
                        />
                        <button
                            type="submit"
                            class="primary"
                            disabled={busy || !term}
                            aria-label="Add tag"
                            title="Add tag"
                        >
                            <Plus size={18} />
                        </button>
                    </form>
                {/if}
                {#key term}
                    {#if results.length}
                        <VList
                            data={results}
                            getKey={(tag) => tag.id}
                            class="my-3 min-h-28 overscroll-contain"
                            style="height:min(40dvh, 23rem, {results.length * 3.25}rem)"
                        >
                            {#snippet children(tag)}
                                {const state = $derived(filters[tag.id])}
                                {const selected = $derived(view === 'filter' ? state === 1 : assigned.includes(tag.id))}
                                {const excluded = $derived(view === 'filter' && state === -1)}
                                <button
                                    class={[
                                        'flex min-h-12 w-full items-center gap-2 rounded-lg px-2 text-left hover:bg-ink/6 focus-visible:-outline-offset-2',
                                        selected && 'bg-accent/10',
                                    ]}
                                    aria-label={action(selected, excluded) + ' ' + tag.name}
                                    disabled={busy}
                                    onclick={() => toggle(tag)}
                                >
                                    {#if folders && tag.folder_type === 'CLOSED'}
                                        <FolderClosed size={16} class="shrink-0" />
                                    {:else if folders && tag.folder_type === 'OPEN'}
                                        <Folder size={16} class="shrink-0" />
                                    {/if}
                                    <TagBadge {tag} />
                                    <span class="ml-auto flex shrink-0 items-center gap-2 text-xs text-soft">
                                        {#if view === 'manage'}
                                            {counts.get(tag.id) ?? 0} <Pencil size={15} />
                                        {:else if selected}
                                            <Check class="text-accent" size={18} />{view === 'filter' ? 'Included' : ''}
                                        {:else if excluded}
                                            <X size={16} /> Excluded
                                        {:else if folders && tag.folder_type === 'CLOSED'}
                                            Closed
                                        {/if}
                                    </span>
                                </button>
                            {/snippet}
                        </VList>
                    {:else}
                        <p class="my-5 text-soft" role="status">{term ? 'No matching tags.' : 'No tags yet.'}</p>
                    {/if}
                {/key}
                {#if connection.migrated}
                    <p class="mb-2 text-xs text-soft">
                        Saving also updates older settings, as in the current interface.
                    </p>
                {/if}
                {#if stale}
                    <p role="alert" class="mb-2 text-accent">
                        Settings changed. Close this dialog and reload settings before editing tags.
                    </p>
                {:else if error}
                    <p role="alert" class="mb-2 text-accent">{error}</p>
                {/if}
                <div class="flex items-center justify-end gap-4 border-t border-edge pt-3">
                    {#if view === 'filter'}
                        <button
                            class="mr-auto min-h-11 text-soft"
                            disabled={busy}
                            onclick={() => {
                                for (const id of Object.keys(filters)) filters[id] = 0;
                            }}
                        >
                            Clear all
                        </button>
                    {/if}
                    <Dialog.Close disabled={busy}>Cancel</Dialog.Close>
                    <button class="primary" disabled={busy || stale} onclick={save}>
                        {busy ? 'Saving…' : view === 'filter' ? 'Apply filters' : 'Save tags'}
                    </button>
                </div>
            {/if}
        </Dialog.Content>
    </Dialog.Portal>
</Dialog.Root>
