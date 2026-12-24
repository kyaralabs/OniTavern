<script lang="ts">
    import { untrack } from 'svelte';
    import { estimateTokenCount, sliceByTokens } from 'tokenx';
    import { getChatCompletionModel } from '#shared/chat-completion-models.js';
    import { createTokenCounter } from '#shared/tokenizers.js';
    import { MAX_SCAN_DEPTH } from '#shared/world-info-activation.js';
    import { world_info_position as positions } from '#shared/world-info-prompt.js';
    import type { Connection } from './connection.svelte.ts';
    import { string, type Fields } from './fields.ts';
    import { entryDefaults, splitKeywords } from './lore-entries.ts';
    import { writingSettings } from './solo.ts';
    import LoreFilters from './LoreFilters.svelte';
    import WritingGroup from './WritingGroup.svelte';

    let {
        entry,
        connection,
        busy,
        change,
    }: {
        entry: Fields;
        connection: Connection;
        busy: boolean;
        change: (patch: Fields) => void;
    } = $props();

    const id = $props.id();
    const field = 'field text-base sm:text-sm';
    const area = 'field block h-auto resize-y py-2 text-base sm:h-auto sm:text-sm';
    const defaults = entryDefaults();
    const original = untrack(() => ({ ...entry }));
    const content = $derived(string(entry.content));
    const settings = $derived(writingSettings(connection.settings ?? {}));
    const counter = createTokenCounter({
        estimateTokenCount,
        sliceByTokens,
        getChatCompletionModel: () => getChatCompletionModel(settings),
        getSettings: () => settings,
    });
    const mode = $derived(entry.constant ? 'constant' : entry.vectorized ? 'vectorized' : 'keys');
    const atDepth = $derived(entry.position === positions.atDepth);

    function place(position: number) {
        if (position === positions.atDepth)
            change({ position, role: entry.role ?? 0, depth: entry.depth ?? defaults.depth });
        else change({ position, role: null });
    }

    function openGroup(event: Event & { currentTarget: HTMLInputElement }) {
        const group = event.currentTarget.closest('details');
        if (group) group.open = true;
    }

    // A literal comma in an imported key must survive edits to the other keys.
    function separateKeys(keys: string[]) {
        return (
            connection.settings?.power_user?.wi_key_input_plaintext === false ||
            splitKeywords(keys.join(', ')).length !== keys.length
        );
    }
</script>

{#snippet keys(key: 'key' | 'keysecondary', label: string)}
    {const initial = $derived(untrack(() => (Array.isArray(entry[key]) ? entry[key] : [])))}
    {const separate = $derived(untrack(() => separateKeys(initial)))}
    <label class="block">
        {label}
        {#if separate}<span class="text-xs text-soft">· One per line</span>{/if}
        <textarea
            class={area}
            rows="2"
            placeholder={separate ? 'One word, phrase or /regex/ per line' : 'Words or /regex/, separated by commas'}
            value={initial.join(separate ? '\n' : ', ')}
            oninput={(event) => {
                const text = event.currentTarget.value;
                change({
                    [key]: separate
                        ? text
                              .split('\n')
                              .map((line) => line.trim())
                              .filter(Boolean)
                        : splitKeywords(text),
                });
            }}
        ></textarea>
    </label>
{/snippet}

{#snippet toggle(key: string, label: string)}
    <label class="flex min-h-11 items-center gap-2">
        <input
            type="checkbox"
            class="accent-accent"
            checked={!!entry[key]}
            onchange={(event) => change({ [key]: event.currentTarget.checked })}
        />
        {label}
    </label>
{/snippet}

{#snippet override(key: string, label: string)}
    <label class="flex min-h-11 items-center justify-between gap-2">
        {label}
        <select
            class="field mt-0 w-32 shrink-0 text-base sm:text-sm"
            value={String(entry[key] ?? '')}
            onchange={(event) => {
                const value = event.currentTarget.value;
                change({ [key]: value ? value === 'true' : null });
            }}
        >
            <option value="">Use global</option>
            <option value="true">Yes</option>
            <option value="false">No</option>
        </select>
    </label>
{/snippet}

{#snippet amount(key: string, label: string, min?: number, max?: number)}
    {const changed = $derived(entry[key] !== original[key])}
    <label class="flex min-h-11 items-center justify-between gap-2">
        {label}
        <input
            type="number"
            class="field mt-0 w-28 shrink-0 text-base sm:text-sm"
            min={changed ? min : undefined}
            max={changed ? max : undefined}
            step={changed && key !== 'probability' ? 1 : 'any'}
            required={changed && key === 'groupWeight'}
            placeholder={key === 'scanDepth' ? 'Global' : '0'}
            value={untrack(() => String(entry[key] ?? defaults[key] ?? ''))}
            oninvalid={openGroup}
            oninput={(event) => {
                const value = event.currentTarget.value;
                change({ [key]: value === '' && key === 'scanDepth' ? null : Number(value) });
            }}
        />
    </label>
{/snippet}

<fieldset class="min-w-0 text-sm" disabled={busy}>
    <div class="grid min-w-0 gap-3 pb-4">
        <div>
            <div class="flex items-center justify-between">
                <label for="{id}-name">Name</label>
                <label class="flex min-h-9 items-center gap-2">
                    <input
                        type="checkbox"
                        class="accent-accent"
                        checked={!entry.disable}
                        onchange={(event) => change({ disable: !event.currentTarget.checked })}
                    />
                    Enabled
                </label>
            </div>
            <textarea
                id="{id}-name"
                rows="1"
                class={area}
                value={string(entry.comment)}
                oninput={(event) => change({ comment: event.currentTarget.value })}
            ></textarea>
        </div>
        <div>
            {@render keys('key', 'Keys')}
            {#if mode === 'constant'}
                <p class="mt-1 text-[13px] text-soft">This entry is always active. Change that in Matching.</p>
            {:else if mode === 'vectorized'}
                <p class="mt-1 text-[13px] text-soft">
                    The preview uses keys. Vector retrieval needs the current interface.
                </p>
            {/if}
        </div>
        <div>
            <div class="flex items-baseline justify-between gap-2">
                <label for="{id}-content">Content</label>
                <span class="text-xs text-soft tabular-nums">
                    ≈ {counter.getTokenCount(content).toLocaleString()} tokens
                </span>
            </div>
            <textarea
                id="{id}-content"
                rows="6"
                class={area}
                value={content}
                oninput={(event) => change({ content: event.currentTarget.value })}
            ></textarea>
        </div>
        <label>
            Insert at
            <select
                class={field}
                value={String(entry.position ?? 0)}
                onchange={(event) => place(Number(event.currentTarget.value))}
            >
                <option value="0">Before character definition</option>
                <option value="1">After character definition</option>
                <option value="5">Before examples</option>
                <option value="6">After examples</option>
                <option value="2">Before Author’s Note</option>
                <option value="3">After Author’s Note</option>
                <option value="4">In chat at depth</option>
                <option value="7">Named outlet</option>
            </select>
        </label>
        {#if atDepth}
            {@render amount('depth', 'Depth in messages', 0)}
            <label>
                Role
                <select
                    class={field}
                    value={String(entry.role ?? 0)}
                    onchange={(event) => change({ role: Number(event.currentTarget.value) })}
                >
                    <option value="0">System</option>
                    <option value="1">User</option>
                    <option value="2">Assistant</option>
                </select>
            </label>
        {:else if entry.position === positions.outlet}
            <label>
                Outlet name
                <input
                    class={field}
                    value={string(entry.outletName)}
                    oninput={(event) => change({ outletName: event.currentTarget.value })}
                />
            </label>
            <p class="text-[13px] text-soft">
                Add <code class="wrap-anywhere">{'{{outlet::' + (string(entry.outletName) || 'name') + '}}'}</code> to a
                prompt to insert this text.
            </p>
        {/if}
    </div>

    <WritingGroup title="Matching" hint="Activation, extra keys and where to look">
        <label class="block">
            Activation
            <select
                class={field}
                value={mode}
                onchange={(event) => {
                    const value = event.currentTarget.value;
                    change({ constant: value === 'constant', vectorized: value === 'vectorized' });
                }}
            >
                <option value="keys">Match keys</option>
                <option value="constant">Always active</option>
                <option value="vectorized">Vectorized</option>
            </select>
        </label>
        {@render toggle('selective', 'Check secondary keys')}
        {#if entry.selective}
            {@render keys('keysecondary', 'Secondary keys')}
            <label class="block">
                When secondary keys are set
                <select
                    class={field}
                    value={String(entry.selectiveLogic ?? 0)}
                    onchange={(event) => change({ selectiveLogic: Number(event.currentTarget.value) })}
                >
                    <option value="0">Match at least one</option>
                    <option value="3">Match all</option>
                    <option value="1">At least one must be absent</option>
                    <option value="2">Match none</option>
                </select>
            </label>
        {/if}
        {@render amount('scanDepth', 'Scan depth', 0, MAX_SCAN_DEPTH)}
        {@render override('caseSensitive', 'Match case')}
        {@render override('matchWholeWords', 'Whole words')}
        <p class="border-t border-edge pt-3 font-medium">Also scan</p>
        {@render toggle('matchCharacterDescription', 'Character description')}
        {@render toggle('matchCharacterPersonality', 'Personality')}
        {@render toggle('matchCharacterDepthPrompt', 'Character note')}
        {@render toggle('matchScenario', 'Scenario')}
        {@render toggle('matchPersonaDescription', 'Persona description')}
        {@render toggle('matchCreatorNotes', 'Creator notes')}
    </WritingGroup>

    <LoreFilters {entry} {connection} {change} />

    <WritingGroup title="Order and chance" hint="Priority, token budget and inclusion groups">
        {@render amount('order', 'Insertion order')}
        {@render toggle('ignoreBudget', 'Ignore the token budget')}
        <label class="flex min-h-11 items-center gap-2">
            <input
                type="checkbox"
                class="accent-accent"
                checked={!!entry.useProbability}
                onchange={(event) => {
                    const useProbability = event.currentTarget.checked;
                    change(
                        useProbability ? { useProbability, probability: entry.probability ?? 100 } : { useProbability },
                    );
                }}
            />
            Use probability
        </label>
        {#if entry.useProbability}
            {@render amount('probability', 'Chance (%)', 0, 100)}
        {/if}
        <label class="block border-t border-edge pt-3">
            Inclusion groups
            <input
                class={field}
                value={untrack(() => string(entry.group))}
                oninput={(event) => change({ group: event.currentTarget.value.trim() })}
            />
        </label>
        <p class="text-[13px] text-soft">
            Separate names with commas. Only one entry per group can be active. A higher weight increases its chances.
        </p>
        {@render amount('groupWeight', 'Group weight', 1, 10000)}
        {@render toggle('groupOverride', 'Prioritize this entry')}
        {@render override('useGroupScoring', 'Group scoring')}
    </WritingGroup>

    <WritingGroup title="Timing and recursion" hint="How long it lasts and which entries it can trigger">
        <p class="text-[13px] text-soft">Durations count messages. Leave blank or use zero to switch a timer off.</p>
        {@render amount('sticky', 'Stay active (sticky)', 0)}
        {@render amount('cooldown', 'Cooldown', 0)}
        {@render amount('delay', 'Delay from chat start', 0)}
        <div class="border-t border-edge pt-2">
            {@render toggle('excludeRecursion', 'Ignore matches in other entries')}
            {@render toggle('preventRecursion', 'Don’t trigger other entries')}
            {@render toggle('delayUntilRecursion', 'Delay until recursion')}
            {#if entry.delayUntilRecursion}
                <label class="flex min-h-11 items-center justify-between gap-2">
                    Recursion level
                    <input
                        type="number"
                        class="field mt-0 w-28 text-base sm:text-sm"
                        min={entry.delayUntilRecursion !== original.delayUntilRecursion ? 1 : undefined}
                        step={entry.delayUntilRecursion !== original.delayUntilRecursion ? 1 : 'any'}
                        placeholder="1"
                        oninvalid={openGroup}
                        value={entry.delayUntilRecursion === true ? '' : String(entry.delayUntilRecursion)}
                        oninput={(event) => change({ delayUntilRecursion: Number(event.currentTarget.value) || true })}
                    />
                </label>
                <p class="text-[13px] text-soft">Lower levels are checked first.</p>
            {/if}
        </div>
    </WritingGroup>

    <WritingGroup title="Automation and metadata" hint={'Entry ID ' + entry.uid}>
        <label class="block">
            Automation ID
            <input
                class={field}
                value={string(entry.automationId)}
                oninput={(event) => change({ automationId: event.currentTarget.value })}
            />
        </label>
        {@render toggle('addMemo', 'Legacy memo flag')}
    </WritingGroup>
</fieldset>
