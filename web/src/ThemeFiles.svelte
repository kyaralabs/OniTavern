<script lang="ts">
    import Ellipsis from '@lucide/svelte/icons/ellipsis';
    import { toast } from 'svelte-sonner';
    import type { Settings } from '../../shared/contracts/settings.ts';
    import { applyTheme, defaultTheme, readThemes, themeSnapshot, type Theme } from './appearance.ts';
    import { storedColor } from './color.ts';
    import type { Connection } from './connection.svelte.ts';
    import { downloadFile } from './download.ts';
    import { string } from './fields.ts';
    import { changeInterfaceFile, updatedList } from './interface-files.ts';

    let {
        connection,
        settings,
        busy = $bindable(false),
        blocked,
    }: {
        connection: Connection;
        settings: Settings;
        busy: boolean;
        blocked: boolean;
    } = $props();

    const name = $derived(string(settings.power_user?.theme ?? defaultTheme));
    const selected = $derived(connection.themes.find((item) => item.name === name));
    let open = $state(false);
    let picker: HTMLInputElement;
    let error = $state('');
    let select: HTMLSelectElement;
    const action = 'min-h-11 rounded-lg bg-ink/5 px-2 text-sm enabled:hover:bg-ink/10 disabled:opacity-50';

    async function run(work: (base: Settings) => Promise<void>) {
        if (blocked || busy) return;
        busy = true;
        error = '';
        try {
            await work(settings);
        } catch (reason) {
            error = reason instanceof Error ? reason.message : 'Could not change the theme.';
            if (!select) toast.error(error);
        } finally {
            busy = false;
            if (select) select.value = selected?.name ?? '';
        }
    }

    async function apply(base: Settings, file?: Theme) {
        const next = file ? applyTheme(base, file) : { ...base, power_user: { ...base.power_user, theme: '' } };
        if (!(await connection.savePreferences(base, next)))
            throw new Error('Could not apply the theme. Check your settings and try again.');
    }

    async function store(file: Theme, original?: Theme) {
        await changeInterfaceFile('themes', file.name, original, file);
        connection.themes = updatedList(connection.themes, file.name, file);
    }

    async function save(base: Settings, replace = false) {
        const title = replace ? name : prompt('New theme name', name)?.trim();
        if (!title || (replace && !confirm('Replace “' + title + '” with your current appearance?'))) return;
        const file = themeSnapshot(base, title, selected);
        await store(file, replace ? selected : undefined);
        if (
            !replace &&
            !(await connection.savePreferences(base, { ...base, power_user: { ...base.power_user, theme: title } }))
        )
            throw new Error('Theme saved. Select it from the list to use it.');
        toast.success('Theme saved.');
    }

    async function remove(base: Settings) {
        if (!selected || !confirm('Delete “' + name + '” and switch to the next available theme?')) return;
        const original = selected;
        const remaining = updatedList(connection.themes, original.name);
        await apply(base, remaining[0]);
        try {
            await changeInterfaceFile('themes', original.name, original);
            connection.themes = remaining;
        } catch {
            throw new Error(
                'Switched themes, but could not delete “' + original.name + '”. Reload to check your files.',
            );
        }
    }

    async function upload(base: Settings) {
        const file = picker.files?.[0];
        picker.value = '';
        if (!file) return;
        const [parsed] = readThemes([JSON.parse(await file.text())]);
        if (!parsed) throw new Error('Choose a theme JSON file with a name.');
        if (
            string(parsed.custom_css).includes('@import') &&
            !confirm('This theme loads additional styles with @import. Import it?')
        )
            return;
        if (typeof parsed.main_text_color === 'string') {
            const color = storedColor(parsed.main_text_color);
            if (!color) throw new Error('Check the text color in this file.');
            parsed.main_text_color = color;
        }
        // Imported themes can be partial. Fill missing properties without selecting the new file.
        await store({ ...themeSnapshot(base, parsed.name), ...parsed });
        toast.success('Imported “' + parsed.name + '”. Select it to use it.');
    }

    function download() {
        const title = name || 'My theme';
        const text = JSON.stringify(themeSnapshot(settings, title, selected), null, 4);
        downloadFile(title + '.json', new Blob([text], { type: 'application/json' }));
    }
</script>

<div class="flex items-center gap-1">
    <select
        aria-label="Theme"
        class="field mt-0 min-w-0 flex-1"
        disabled={blocked || !connection.themes.length}
        bind:this={select}
        value={selected?.name ?? ''}
        onchange={(event) => {
            const theme = connection.themes.find((item) => item.name === event.currentTarget.value);
            if (theme) void run((base) => apply(base, theme));
        }}
    >
        {#if !selected}<option value="" disabled>{name || 'Custom'}</option>{/if}
        {#each connection.themes as theme (theme)}
            <option value={theme.name}>{theme.name}</option>
        {/each}
    </select>
    <button
        class="drawer-action shrink-0 aria-expanded:bg-ink/8 aria-expanded:text-accent sm:size-10"
        aria-label="Manage themes"
        title="Manage themes"
        aria-expanded={open}
        onclick={() => (open = !open)}
    >
        <Ellipsis size={18} />
    </button>
</div>
<input
    bind:this={picker}
    type="file"
    accept=".json,application/json"
    hidden
    aria-label="Import theme"
    onchange={() => run(upload)}
/>

{#if open}
    <fieldset class="mt-2 grid grid-cols-2 gap-1.5" disabled={blocked}>
        <button class={action} onclick={() => run((base) => save(base))}>Save as new</button>
        <button class={action} disabled={!selected} onclick={() => run((base) => save(base, true))}>
            Update theme
        </button>
        <button class={action} onclick={() => picker.click()}>Import JSON</button>
        <button class={action} onclick={download}>Export JSON</button>
        <button class={action} disabled={!selected} onclick={() => run((base) => apply(base, selected))}>
            Reapply theme
        </button>
        <button class={[action, 'text-accent']} disabled={!selected} onclick={() => run(remove)}>Delete theme</button>
    </fieldset>
    <p class="mt-2 text-[13px] text-soft">
        Update replaces the selected file. Export downloads your current appearance.
    </p>
{/if}
{#if error}<p role="alert" class="mt-2 text-sm wrap-anywhere text-accent">{error}</p>{/if}
