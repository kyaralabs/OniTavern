<script lang="ts">
    import Trash2 from '@lucide/svelte/icons/trash-2';
    import { untrack } from 'svelte';
    import { tagName, type Tag } from './tags.ts';
    import TagBadge from './TagBadge.svelte';

    let {
        tag,
        list,
        count,
        folders,
        cancel,
        done,
        remove,
    }: {
        tag: Tag;
        list: Tag[];
        count: number;
        folders: boolean;
        cancel: () => void;
        done: (edited: Tag, position?: number) => void;
        remove: (merge: string) => void;
    } = $props();

    let draft = $state(untrack(() => ({ ...tag })));
    const initial = untrack(() => list.indexOf(tag) + 1);
    let position = $state(initial);
    let deleting = $state(false);
    let merge = $state('');
    // The existing picker stores rgba(), while a native color input expects hex.
    function pickerColor(value: string) {
        const rgb = /^rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/i.exec(value);
        return rgb
            ? '#' +
                  rgb
                      .slice(1)
                      .map((part) => Number(part).toString(16).padStart(2, '0'))
                      .join('')
            : value;
    }

    const duplicate = $derived(
        draft.name.trim() !== tag.name &&
            list.some((item) => item.id !== tag.id && tagName(item.name) === tagName(draft.name)),
    );
</script>

{#snippet color(key: 'color' | 'color2', label: string)}
    <div class="flex items-center justify-between gap-2">
        <label class="flex min-h-11 flex-1 items-center justify-between gap-2">
            {label}
            <span
                class="relative h-8 w-12 rounded-lg border border-edge"
                style:background-color={
                    draft[key] || (key === 'color' ? 'var(--SmartThemeBlurTintColor)' : 'var(--SmartThemeBodyColor)')
                }
            >
                <input
                    type="color"
                    class="absolute inset-0 size-full cursor-pointer opacity-0 focus-visible:opacity-100"
                    value={pickerColor(draft[key] || (key === 'color' ? '#333338' : '#e8e7df'))}
                    oninput={(event) => (draft[key] = event.currentTarget.value)}
                />
            </span>
        </label>
        <button
            type="button"
            class="min-h-11 px-2 text-soft hover:text-accent"
            aria-label={'Reset ' + label}
            onclick={() => (draft[key] = '')}
        >
            Reset
        </button>
    </div>
{/snippet}

{#if deleting}
    <p class="mt-4 wrap-anywhere">Delete “{tag.name}” from {count} {count === 1 ? 'assignment' : 'assignments'}?</p>
    <p class="mt-2 text-soft">This includes group assignments. Lorebook filters that refer to this tag won’t change.</p>
    <label class="mt-4 block">
        Move assignments to
        <select class="field" bind:value={merge}>
            <option value="">No replacement</option>
            {#each list as other (other.id)}
                {#if other.id !== tag.id}<option value={other.id}>{other.name}</option>{/if}
            {/each}
        </select>
    </label>
    <div class="mt-5 flex justify-end gap-4">
        <button onclick={() => (deleting = false)}>Cancel</button>
        <button class="primary" onclick={() => remove(merge)}>{merge ? 'Merge tags' : 'Delete tag'}</button>
    </div>
{:else}
    <form
        class="mt-4 grid gap-3"
        onsubmit={(event) => {
            event.preventDefault();
            if (!draft.name.trim() || duplicate) return;
            done({ ...draft, name: draft.name.trim() }, position === initial ? undefined : position);
        }}
    >
        <label>Tag name<input class="field text-base" required bind:value={draft.name} /></label>
        {#if duplicate}<p role="alert" class="text-accent">A tag with this name already exists.</p>{/if}
        <div class="rounded-xl bg-ink/5 px-3 py-2">
            <div class="flex justify-center py-1"><TagBadge tag={draft} /></div>
            {@render color('color', 'Background')}
            {@render color('color2', 'Text color')}
        </div>
        <label class="flex min-h-10 items-center gap-2">
            <input
                type="checkbox"
                class="size-4 accent-accent"
                checked={!!draft.is_hidden_on_character_card}
                onchange={(event) => (draft.is_hidden_on_character_card = event.currentTarget.checked)}
            />
            Hide on character cards
        </label>
        {#if folders}
            <label>
                Folder behavior
                <select
                    class="field"
                    value={draft.folder_type ?? 'NONE'}
                    onchange={(event) => (draft.folder_type = event.currentTarget.value)}
                >
                    <option value="NONE">Regular tag</option>
                    <option value="OPEN">Open folder</option>
                    <option value="CLOSED">Closed until included</option>
                </select>
            </label>
        {/if}
        {#if list.length > 1}
            <label class="flex items-center justify-between gap-3">
                Manual position
                <input class="field mt-0 w-20" type="number" required min="1" max={list.length} bind:value={position} />
            </label>
        {/if}
        <div class="mt-1 flex items-center justify-end gap-4 border-t border-edge pt-4">
            <button
                type="button"
                class="drawer-action mr-auto"
                title="Delete or merge"
                aria-label="Delete or merge"
                onclick={() => (deleting = true)}
            >
                <Trash2 size={17} />
            </button>
            <button type="button" class="min-h-11" onclick={cancel}>Cancel</button>
            <button class="primary" disabled={!draft.name.trim() || duplicate}>Done</button>
        </div>
    </form>
{/if}
