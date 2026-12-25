<script lang="ts">
    import Folder from '@lucide/svelte/icons/folder';
    import FolderPlus from '@lucide/svelte/icons/folder-plus';
    import Image from '@lucide/svelte/icons/image';
    import Pencil from '@lucide/svelte/icons/pencil';
    import Trash2 from '@lucide/svelte/icons/trash-2';
    import { SvelteMap } from 'svelte/reactivity';
    import type { Reply } from '../../shared/contracts/responses.ts';
    import { api } from './api.ts';
    import { thumbnail } from './backgrounds.ts';

    let {
        data,
        images,
        active = $bindable(),
        manage,
        selected,
        run,
    }: {
        data: Reply<'POST /api/backgrounds/folders'>;
        images: string[];
        active: string;
        manage: boolean;
        selected: string[];
        run: (work: () => Promise<void>) => Promise<void>;
    } = $props();

    const current = $derived(data.folders.find((folder) => folder.id === active));
    const assigning = $derived(manage && selected.length > 0);
    const covers = $derived.by(() => {
        const preferred = new Map(data.folders.map(({ id, thumbnailFile }) => [id, thumbnailFile]));
        const result = new SvelteMap<string, string>();
        for (const file of images) {
            for (const id of data.imageFolderMap[file] ?? []) {
                if (!result.has(id) || preferred.get(id) === file) result.set(id, file);
            }
        }
        return result;
    });

    // A mixed checkbox leaves existing memberships alone until the user changes it.
    let choices = $derived(
        data.folders.map(({ id, name }) => {
            const count = selected.filter((file) => data.imageFolderMap[file]?.includes(id)).length;
            const initial = count === 0 ? false : count === selected.length ? true : undefined;
            return { id, name, initial, checked: initial };
        }),
    );
    const changes = $derived(choices.filter((folder) => folder.checked !== folder.initial));
    const paths = $derived(selected.map((file) => 'backgrounds/' + file));

    function create() {
        const name = prompt(assigning ? 'New folder for the selected backgrounds' : 'New folder name')?.trim();
        if (!name) return;
        return run(async () => {
            const { id } = await api('POST /api/image-metadata/folders/create', { body: { name } });
            if (!assigning) return;
            try {
                await api('POST /api/image-metadata/folders/assign', { body: { id, paths } });
            } catch {
                throw new Error('Created “' + name + '”. Check which backgrounds were added before trying again.');
            }
        });
    }

    function update(id: string, change: { name: string } | { thumbnailFile: string }) {
        return run(async () => {
            await api('POST /api/image-metadata/folders/update', { body: { id, ...change } });
        });
    }

    function rename() {
        if (!current) return;
        const name = prompt('Rename folder', current.name)?.trim();
        if (name && name !== current.name) return update(current.id, { name });
    }

    function remove() {
        if (!current || !confirm('Delete folder “' + current.name + '”? All backgrounds will be kept.')) return;
        return run(async () => {
            await api('POST /api/image-metadata/folders/delete', { body: { id: active } });
        });
    }

    async function apply() {
        for (const { id, name, checked } of changes) {
            const route = checked
                ? 'POST /api/image-metadata/folders/assign'
                : 'POST /api/image-metadata/folders/unassign';
            try {
                await api(route, { body: { id, paths } });
            } catch {
                throw new Error('Could not update “' + name + '”. Earlier folder changes may have been saved.');
            }
        }
    }

    const tile =
        'flex min-h-11 shrink-0 items-center gap-2 rounded-lg px-2 hover:bg-ink/8 focus-visible:-outline-offset-2 aria-pressed:bg-accent/12 aria-pressed:text-accent';
</script>

{#if data.folders.length || manage}
    <div
        class={['flex min-w-0 items-center gap-1 text-[13px]', assigning && 'max-sm:flex-wrap']}
        role="group"
        aria-label="Background folders"
    >
        {#if data.folders.length}
            {#if !assigning}
                <button class={tile} aria-pressed={!active} onclick={() => (active = '')}>All</button>
            {/if}
            <div
                class={['flex min-w-0 grow gap-1 overflow-x-auto overscroll-contain', assigning && 'max-sm:basis-full']}
            >
                {#each choices as folder (folder.id)}
                    {#if assigning}
                        <label class={[tile, 'cursor-pointer has-checked:bg-accent/10']} title={folder.name}>
                            <input
                                type="checkbox"
                                class="size-4 accent-accent"
                                checked={folder.checked === true}
                                indeterminate={folder.checked === undefined}
                                onchange={(event) => {
                                    const checked = event.currentTarget.checked;
                                    choices = choices.map((item) =>
                                        item.id === folder.id ? { ...item, checked } : item,
                                    );
                                }}
                            />
                            <span class="max-w-28 truncate">{folder.name}</span>
                        </label>
                    {:else}
                        {const file = $derived(covers.get(folder.id))}
                        <button
                            class={tile}
                            title={folder.name}
                            aria-pressed={active === folder.id}
                            onclick={() => (active = folder.id)}
                        >
                            {#if file}
                                <img
                                    class="h-7 w-10 rounded object-cover"
                                    src={thumbnail(file)}
                                    loading="lazy"
                                    alt=""
                                />
                            {:else}
                                <Folder size={17} />
                            {/if}
                            <span class="max-w-28 truncate">{folder.name}</span>
                        </button>
                    {/if}
                {/each}
            </div>
            {#if assigning}
                <button
                    class="min-h-11 shrink-0 rounded-lg px-2 font-medium text-accent disabled:text-soft disabled:opacity-60"
                    disabled={!changes.length}
                    onclick={() => run(apply)}
                >
                    Apply folders
                </button>
                {#if current && selected.length === 1 && !changes.length}
                    <button
                        class="drawer-action shrink-0"
                        aria-label="Set as folder cover"
                        title={'Set as cover for ' + current.name}
                        onclick={() => update(active, { thumbnailFile: selected[0] })}
                    >
                        <Image size={17} />
                    </button>
                {/if}
            {:else if manage && current}
                <button
                    class="drawer-action shrink-0"
                    aria-label="Rename folder"
                    title="Rename folder"
                    onclick={rename}
                >
                    <Pencil size={16} />
                </button>
                <button
                    class="drawer-action shrink-0"
                    aria-label="Delete folder"
                    title="Delete folder"
                    onclick={remove}
                >
                    <Trash2 size={16} />
                </button>
            {/if}
        {/if}
        {#if manage && !changes.length}
            <button
                class={[tile, 'text-soft']}
                aria-label="New folder"
                title={assigning ? 'Add selection to a new folder' : 'New folder'}
                onclick={create}
            >
                <FolderPlus size={18} />
                {#if !data.folders.length}New folder{/if}
            </button>
        {/if}
    </div>
{/if}
