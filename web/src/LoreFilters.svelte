<script lang="ts">
    import ChevronDown from '@lucide/svelte/icons/chevron-down';
    import X from '@lucide/svelte/icons/x';
    import { getAbortSignal } from 'svelte';
    import { SvelteMap } from 'svelte/reactivity';
    import { GENERATION_TYPE_TRIGGERS } from '#shared/prompt-constants.js';
    import { filterItems, type CharacterFilter, type FilterItem } from '#shared/world-info-character-filter.js';
    import { listCharacters } from './characters.ts';
    import type { Connection } from './connection.svelte.ts';
    import { fields, string, type Fields } from './fields.ts';

    let {
        entry,
        connection,
        change,
    }: {
        entry: Fields;
        connection: Connection;
        change: (patch: Fields) => void;
    } = $props();

    let open = $state(false);
    const filter = $derived(entry.characterFilter as CharacterFilter | undefined);
    const legacy = $derived(Array.isArray(filter) ? undefined : filter);
    const items = $derived(filterItems(filter));
    const triggers = $derived(Array.isArray(entry.triggers) ? entry.triggers : []);

    // Load the library only on opening this group. A missing target must remain editable.
    const cards = $derived(listCharacters(getAbortSignal()).catch(() => undefined));
    const types = ['character', 'tag', 'persona'];
    function targets(characters: Awaited<ReturnType<typeof listCharacters>> = []) {
        const settings = connection.settings;
        const options = new SvelteMap<string, string>();
        for (const card of characters) {
            const name = card.avatar.replace(/\.[^/.]+$/, '');
            options.set('character:' + name, name);
        }
        for (const tag of Array.isArray(settings?.tags) ? settings.tags : []) {
            options.set('tag:' + fields(tag).id, string(fields(tag).name));
        }
        for (const [file, name] of Object.entries(fields(settings?.power_user?.personas))) {
            options.set('persona:' + file, string(name) || file);
        }
        return options;
    }

    function keyOf(item: FilterItem) {
        return item.type + ':' + item.name;
    }

    // Both original multi-selects save options in menu order, regardless of click order.
    function save(options: Map<string, string>, selected: FilterItem[]) {
        const order = new Map(Array.from(options.keys(), (key, index) => [key, index]));
        const rank = (item: FilterItem) => order.get(keyOf(item)) ?? options.size;
        change({ characterFilter: selected.sort((a, b) => rank(a) - rank(b)) });
    }

    function add(select: HTMLSelectElement, options: Map<string, string>) {
        const value = select.value;
        select.value = '';
        const split = value.indexOf(':');
        const item = { type: value.slice(0, split), name: value.slice(split + 1), state: 'oneOf' };
        save(options, [...items, item]);
    }

    function modify(options: Map<string, string>, target: FilterItem, state?: string) {
        const characterFilter = state
            ? items.map((item) => (item === target ? { ...item, state } : item))
            : items.filter((item) => item !== target);
        save(options, characterFilter);
    }

    function trigger(type: string, checked: boolean) {
        const selected = checked ? [...triggers, type] : triggers.filter((trigger) => trigger !== type);
        change({
            triggers: selected.sort(
                (a, b) => GENERATION_TYPE_TRIGGERS.indexOf(a) - GENERATION_TYPE_TRIGGERS.indexOf(b),
            ),
        });
    }
</script>

<details class="group/section border-t border-edge" bind:open>
    <summary class="flex min-h-14 cursor-pointer items-center gap-2 px-3 py-2 hover:bg-ink/5">
        <span class="min-w-0 grow">
            <span class="block font-medium">Filters</span>
            <span class="block text-[13px] text-soft">Characters, tags, personas and reply types</span>
        </span>
        <ChevronDown size={16} class="shrink-0 text-soft group-open/section:rotate-180" />
    </summary>
    {#if open}
        <div class="space-y-2 px-3 pb-3">
            {#await cards}
                <p class="text-soft">Loading characters…</p>
            {:then characters}
                {const options = $derived(targets(characters))}
                {#if !characters}
                    <p class="text-accent">Could not load characters. Reopen this entry to try again.</p>
                {/if}
                {#if legacy && !legacy.isExclude && (legacy.names?.length ?? 0) > 1 && (legacy.tags?.length ?? 0) > 1}
                    <p class="text-accent">
                        This older filter matches any listed character with any listed tag. Editing it makes every
                        listed tag required.
                    </p>
                {/if}
                <label class="block">
                    Add a filter
                    <select
                        class="field text-base sm:text-sm"
                        value=""
                        onchange={(event) => add(event.currentTarget, options)}
                    >
                        <option disabled value="">Choose a target</option>
                        {#each types as type (type)}
                            <optgroup label={type}>
                                {#each options as [key, name] (key)}
                                    {#if key.startsWith(type + ':') && !items.some((item) => keyOf(item) === key)}
                                        <option value={key}>{name}</option>
                                    {/if}
                                {/each}
                            </optgroup>
                        {/each}
                    </select>
                </label>
                {#each items as item, index (index)}
                    {const label = $derived(options.get(keyOf(item)) || item.name + ' (missing)')}
                    <div class="flex items-center gap-1">
                        <span class="min-w-0 grow wrap-anywhere">
                            <small class="block text-soft capitalize">{item.type}</small>{label}
                        </span>
                        <select
                            class="field mt-0 w-28 shrink-0 px-1 text-base sm:text-sm"
                            aria-label={'Rule for ' + label}
                            value={item.state}
                            onchange={(event) => modify(options, item, event.currentTarget.value)}
                        >
                            <option value="oneOf">One of</option>
                            <option value="required">Required</option>
                            <option value="excluded">Excluded</option>
                        </select>
                        <button
                            class="drawer-action shrink-0"
                            type="button"
                            aria-label={'Remove ' + label}
                            onclick={() => modify(options, item)}
                        >
                            <X size={16} />
                        </button>
                    </div>
                {/each}
                {#each ['character', 'persona'] as type (type)}
                    {#if items.filter((item) => item.type === type && item.state === 'required').length > 1}
                        <p class="text-accent">Only one {type} can be active at a time. This entry will never match.</p>
                    {/if}
                {/each}
            {/await}
            <p class="border-t border-edge pt-3 font-medium">Reply types</p>
            <p class="text-[13px] text-soft">Leave all unchecked to allow every type.</p>
            <div class="grid grid-cols-2 gap-x-1 text-[13px]">
                {#each GENERATION_TYPE_TRIGGERS as type (type)}
                    <label class="flex min-h-11 items-center gap-1.5 capitalize">
                        <input
                            type="checkbox"
                            class="accent-accent"
                            checked={triggers.includes(type)}
                            onchange={(event) => trigger(type, event.currentTarget.checked)}
                        />
                        {type}
                    </label>
                {/each}
            </div>
        </div>
    {/if}
</details>
