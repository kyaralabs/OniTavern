<script lang="ts">
    import ArrowLeft from '@lucide/svelte/icons/arrow-left';
    import { onMount, untrack } from 'svelte';
    import { toast } from 'svelte-sonner';
    import { world_info_insertion_strategy as strategy } from '#shared/world-info-entries.ts';
    import BookChoices from './BookChoices.svelte';
    import type { Connection } from './connection.svelte.ts';
    import { fields } from './fields.ts';
    import { globalBooks, loreSettings, withGlobalBooks, withLoreSettings } from './lore-settings.ts';
    import WritingGroup from './WritingGroup.svelte';

    let { connection, global, close }: { connection: Connection; global: boolean; close: () => void } = $props();
    const saved = untrack(() => connection.settings);
    const selected = saved ? globalBooks(saved) : [];
    let books = $state.raw(selected);
    const separateKeys = saved?.power_user?.wi_key_input_plaintext === false;
    let separate = $state(separateKeys);
    const original = loreSettings(fields(saved?.world_info_settings ?? saved));
    const draft = $state({ ...original });
    const changes = $derived(
        Object.entries(draft).filter(([key, value]) => !Object.is(value, original[key as keyof typeof original])),
    );
    const stale = $derived(connection.stale || saved !== connection.settings);
    const busy = $derived(!!connection.pending || !!connection.loading);
    let error = $state('');
    let back = $state<HTMLButtonElement>();
    onMount(() => back?.focus());

    const limits = {
        world_info_depth: ['Scan depth', 0, 1000, 'Recent messages to check'],
        world_info_budget: ['Context share (%)', 1, 100, 'Space for lore in the prompt'],
        world_info_budget_cap: ['Token cap', 0, 65536, '0 uses the full context share'],
        world_info_min_activations: ['Minimum activations', 0, 100, 'Look further back for this many entries'],
        world_info_min_activations_depth_max: ['Maximum depth', 0, 100, '0 allows the entire chat'],
        world_info_max_recursion_steps: ['Maximum scans', 0, 10, '1 scans once, 0 sets no limit'],
    } as const;

    export function dirty() {
        return JSON.stringify(books) !== JSON.stringify(selected) || changes.length > 0 || separate !== separateKeys;
    }

    export function canClose() {
        return (
            !busy &&
            (!dirty() || confirm(global ? 'Discard unsaved global books?' : 'Discard unsaved activation settings?'))
        );
    }

    async function save(event: SubmitEvent) {
        event.preventDefault();
        if (!saved || busy || stale || !dirty() || connection.generating || connection.inspecting) return;
        error = '';
        const next = global ? withGlobalBooks(saved, books) : withLoreSettings(saved, Object.fromEntries(changes));
        if (separate !== separateKeys) next.power_user = { ...saved.power_user, wi_key_input_plaintext: !separate };
        if (!(await connection.savePreferences(saved, next))) {
            error = 'Could not save settings. Your changes are still here. Try again.';
            return;
        }
        toast.success(global ? 'Global books saved.' : 'Activation settings saved.');
        close();
    }
</script>

{#snippet amount(key: keyof typeof limits)}
    {const [label, min, max, hint] = $derived(limits[key])}
    {const changed = $derived(!Object.is(draft[key], original[key]))}
    <label class="flex min-h-11 items-center gap-2">
        <span class="grow">
            {label}
            <span class="block text-xs text-soft">{hint}</span>
        </span>
        <input
            type="number"
            class="field mt-0 w-24 shrink-0 text-base sm:text-sm"
            aria-label={label}
            min={changed ? min : undefined}
            max={changed ? max : undefined}
            step={changed ? 1 : 'any'}
            required={changed}
            bind:value={draft[key]}
            oninvalid={(event) => {
                const group = event.currentTarget.closest('details');
                if (group) group.open = true;
            }}
            oninput={(event) => {
                if (event.currentTarget.valueAsNumber > 0) {
                    if (key === 'world_info_min_activations') draft.world_info_max_recursion_steps = 0;
                    if (key === 'world_info_max_recursion_steps') draft.world_info_min_activations = 0;
                }
            }}
        />
    </label>
{/snippet}

<form class="flex h-full flex-col" onsubmit={save}>
    <div class="min-h-24 space-y-3 overflow-y-auto overscroll-contain">
        <button
            type="button"
            class="chat-option text-soft"
            bind:this={back}
            disabled={busy}
            onclick={() => canClose() && close()}
        >
            <ArrowLeft size={16} /> Lorebooks
        </button>
        {#if global}
            <div>
                <h3 class="font-semibold">Global books</h3>
                <p class="text-[13px] text-soft">
                    Use these books in every chat. Entry keys and activation rules still apply.
                </p>
            </div>
            <div class="rounded-xl border border-edge p-2">
                <BookChoices
                    names={connection.worldNames}
                    selected={books}
                    change={(next) => (books = next)}
                    disabled={busy}
                />
            </div>
        {:else}
            <div>
                <h3 class="font-semibold">Advanced activation</h3>
                <p class="text-[13px] text-soft">These settings apply to all lorebooks.</p>
            </div>
            <fieldset class="min-w-0 rounded-xl border border-edge" disabled={busy}>
                <div class="space-y-3 p-3">
                    {@render amount('world_info_depth')}
                    {@render amount('world_info_budget')}
                </div>
                <WritingGroup title="Match keys" hint="Names, capitalization and group scoring">
                    <label class="chat-option px-0">
                        <input type="checkbox" class="accent-accent" bind:checked={separate} />
                        Edit keys one per line
                    </label>
                    <label class="chat-option px-0">
                        <input type="checkbox" class="accent-accent" bind:checked={draft.world_info_include_names} />
                        Include speaker names
                    </label>
                    <label class="chat-option px-0">
                        <input type="checkbox" class="accent-accent" bind:checked={draft.world_info_case_sensitive} />
                        Match case
                    </label>
                    <label class="chat-option px-0">
                        <input
                            type="checkbox"
                            class="accent-accent"
                            bind:checked={draft.world_info_match_whole_words}
                        />
                        Match whole words
                    </label>
                    <label class="chat-option px-0">
                        <input
                            type="checkbox"
                            class="accent-accent"
                            bind:checked={draft.world_info_use_group_scoring}
                        />
                        Favor entries with more matching keys in each group
                    </label>
                </WritingGroup>
                <WritingGroup title="Budget and priority" hint="Token cap, alerts and book order">
                    {@render amount('world_info_budget_cap')}
                    <label class="chat-option px-0">
                        <input type="checkbox" class="accent-accent" bind:checked={draft.world_info_overflow_alert} />
                        Warn when lore exceeds the budget
                    </label>
                    <label class="block">
                        After chat and persona lore
                        <select class="field text-base sm:text-sm" bind:value={draft.world_info_character_strategy}>
                            <option value={strategy.character_first}>Character books first</option>
                            <option value={strategy.global_first}>Global books first</option>
                            <option value={strategy.evenly}>Combine by entry order</option>
                            {#if !Object.values(strategy).includes(draft.world_info_character_strategy)}
                                <option value={draft.world_info_character_strategy}>
                                    Saved strategy {draft.world_info_character_strategy}
                                </option>
                            {/if}
                        </select>
                    </label>
                </WritingGroup>
                <WritingGroup title="Additional scans" hint="Recursion and minimum activations">
                    <label class="chat-option px-0">
                        <input type="checkbox" class="accent-accent" bind:checked={draft.world_info_recursive} />
                        Let entries trigger other entries
                    </label>
                    {@render amount('world_info_max_recursion_steps')}
                    {@render amount('world_info_min_activations')}
                    {@render amount('world_info_min_activations_depth_max')}
                    <p class="text-[13px] text-soft">
                        Setting a minimum number of activations clears the scan limit, and vice versa.
                    </p>
                </WritingGroup>
            </fieldset>
        {/if}
    </div>
    {#if dirty() || stale || error}
        <div class="space-y-2 border-t border-edge pt-2">
            {#if stale}
                <p role="alert">Settings changed. Copy your edits and reload before saving.</p>
            {:else if error}
                <p role="alert">{error}</p>
            {/if}
            <div class="flex gap-2">
                <button type="button" class="chat-option w-auto text-soft" disabled={busy} onclick={close}>
                    Discard
                </button>
                <button
                    type="submit"
                    class="primary grow"
                    disabled={busy || stale || connection.generating || connection.inspecting}
                >
                    Save settings
                </button>
            </div>
        </div>
    {/if}
</form>
