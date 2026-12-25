<script lang="ts">
    import ChevronDown from '@lucide/svelte/icons/chevron-down';
    import type { Settings } from '../../shared/contracts/settings.ts';
    import { newIntegrity } from './chat.ts';
    import { string, type Fields } from './fields.ts';
    import { invalidScript, regexPresets, scopes, type RegexEdit, type readScripts } from './regex-settings.ts';

    let {
        settings,
        lists,
        character,
        save,
    }: {
        settings: Settings;
        lists: ReturnType<typeof readScripts>;
        character: boolean;
        save: (edit: RegexEdit) => Promise<boolean>;
    } = $props();

    const available = $derived(regexPresets(settings) ?? []);
    const active = $derived(available.find((item) => item.isSelected) ?? available[0]);
    let selected = $derived(string(active?.id));
    const choice = $derived(available.find((item) => item.id === selected));
    let name = $state('');

    async function capture(original?: Fields) {
        const id = original?.id ?? newIntegrity();
        const preset: Fields = { ...original, id, name: original?.name ?? name.trim() };
        const edit: RegexEdit = {};
        for (const scope of scopes) {
            if (scope === 'scoped' && !character) continue;
            const list = lists[scope];
            // Older cards and writing presets can have scripts without permanent IDs.
            const scripts = list.map((script) =>
                script.id || invalidScript(script) ? script : { ...script, id: newIntegrity() },
            );
            if (scripts.some((script, i) => script !== list[i])) edit[scope] = scripts;
            preset[scope] = scripts.filter((script) => !script.disabled).map(({ id }) => ({ id }));
        }
        const updated = original
            ? available.map((item) => (item === original ? preset : item))
            : [...available, preset];
        edit.presets = updated.map((item) => ({ ...item, isSelected: item.id === id }));
        if (await save(edit)) name = '';
    }

    async function remove() {
        if (!choice || !confirm('Delete “' + choice.name + '”?')) return;
        const presets = available.filter((item) => item !== choice);
        if (choice === active && presets.length) {
            const remaining = presets.map((item, index) => ({ ...item, isSelected: index === 0 }));
            await save({ presets: remaining, apply: string(presets[0].id) });
        } else await save({ presets });
    }
</script>

<details class="group rounded-xl border border-edge">
    <summary class="flex min-h-11 cursor-pointer items-center justify-between gap-2 px-3 font-medium">
        Regex presets
        <span class="ml-auto truncate text-[13px] font-normal text-soft">{string(active?.name)}</span>
        <ChevronDown size={16} class="shrink-0 group-open:rotate-180" />
    </summary>
    <div class="grid min-w-0 gap-2 px-3 pb-3">
        <p class="text-[13px] text-soft">
            Remember which scripts are enabled and their order. Applying a preset also changes scripts in the active
            writing preset and open character.
        </p>
        {#if available.length}
            <select class="field" aria-label="Regex preset" bind:value={selected}>
                {#each available as option, i (i)}
                    <option value={string(option.id)}>{string(option.name)}</option>
                {/each}
            </select>
            <div class="flex flex-wrap gap-4">
                <button class="min-h-11 text-accent" disabled={!choice} onclick={() => save({ apply: selected })}>
                    Apply
                </button>
                <button class="min-h-11" disabled={!choice} onclick={() => capture(choice)}>Update preset</button>
                <button class="ml-auto min-h-11 text-soft" disabled={!choice} onclick={remove}>Delete preset</button>
            </div>
        {/if}
        <form
            class="flex items-center gap-2"
            onsubmit={(e) => {
                e.preventDefault();
                void capture();
            }}
        >
            <input
                class="field mt-0 min-w-0"
                aria-label="New regex preset"
                placeholder="New preset name"
                bind:value={name}
            />
            <button class="primary shrink-0" disabled={!name.trim()}>Save new</button>
        </form>
    </div>
</details>
