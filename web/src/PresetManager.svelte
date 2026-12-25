<script lang="ts">
    import ArrowLeft from '@lucide/svelte/icons/arrow-left';
    import Check from '@lucide/svelte/icons/check';
    import Download from '@lucide/svelte/icons/download';
    import Upload from '@lucide/svelte/icons/upload';
    import sanitize from 'sanitize-filename';
    import { untrack } from 'svelte';
    import { toast } from 'svelte-sonner';
    import { isRetiredChatSource } from '#shared/removed-apis.ts';
    import { api } from './api.ts';
    import type { Connection } from './connection.svelte.ts';
    import { downloadFile } from './download.ts';
    import { fields, string, type Fields } from './fields.ts';
    import { isSource, providers } from './providers.ts';
    import {
        applyPreset,
        changeName,
        checkedFile,
        currentPreset,
        privateFields,
        replyPrefix,
        withoutConnection,
        type PresetChange,
        type PresetKind,
    } from './writing-presets.ts';

    let { connection, kind, close }: { connection: Connection; kind: PresetKind; close: () => void } = $props();
    const writing = $derived(kind === 'openai');
    const noun = $derived(writing ? 'preset' : 'template');
    const formatting = $derived(connection.baseline.formatting);
    const active = $derived(writing ? connection.presetName : formatting.reasoning.name);
    const files = $derived(connection.library[kind]);
    const names = $derived([...files.keys()].sort((a, b) => a.localeCompare(b)));
    let name = $state(untrack(() => (files.has(active) ? active : '')));
    const selected = $derived(files.get(name));
    const source = $derived(selected?.chat_completion_source);
    let bind = $state(untrack(() => connection.bindPreset));
    let input: HTMLInputElement;
    let working = $state(false);
    let error = $state('');
    let includeConnection = $state(false);
    let includeTemplate = $state(true);
    let includePrefix = $state(false);
    const busy = $derived(
        working || !!connection.pending || connection.generating || connection.stale || connection.dirty,
    );

    async function run(action: () => Promise<void>) {
        if (busy) return;
        error = connection.error = '';
        working = true;
        try {
            await action();
        } catch {
            error = 'Could not read this ' + noun + '. Check its format and try again.';
        } finally {
            working = false;
        }
    }

    async function commit(change: PresetChange, notice: string) {
        if (!(await connection.saveConfiguration(change))) {
            error = connection.error || 'Could not save your changes.';
            return;
        }
        name = change.save?.name ?? (change.remove ? '' : name);
        toast.success(notice);
        return true;
    }

    async function saveBinding() {
        const settings = structuredClone(connection.settings!);
        (settings.oai_settings ?? settings).bind_preset_to_connection = bind;
        await commit({ apiId: kind, settings }, 'Preference saved.');
    }

    async function apply() {
        if (!selected || !connection.settings) return;
        const change = applyPreset(connection.settings, kind, name, selected, bind);
        if (await commit(change, writing ? 'Preset applied.' : 'Template applied.')) close();
    }

    function validName(value: string) {
        if (!value || sanitize(value) !== value || sanitize(value + '.json') !== value + '.json') {
            error = 'Choose a shorter file name without special characters.';
            return false;
        }
        if (
            names.some((item) => item !== value && item.localeCompare(value, undefined, { sensitivity: 'base' }) === 0)
        ) {
            error = 'A file already has a similar name. Choose a different one.';
            return false;
        }
        return true;
    }

    async function save(action: 'update' | 'copy' | 'rename') {
        const settings = connection.settings;
        if (!settings) return;
        const rename = action === 'rename';
        const destination =
            action === 'update' ? name : prompt(rename ? 'New name' : 'Save as', rename ? name : '')?.trim();
        if (!destination || !validName(destination)) return;
        if (files.has(destination)) {
            if (rename) {
                error = 'That name is already in use.';
                return;
            }
            if (
                !confirm(
                    'Replace “' +
                        destination +
                        '” with your current ' +
                        (writing ? 'writing and connection settings?' : 'reasoning format?'),
                )
            )
                return;
        }
        const preset = rename
            ? { ...selected }
            : currentPreset(kind, destination, files.get(destination) ?? files.get(active), settings);
        if (!writing) preset.name = destination;
        await commit(
            {
                apiId: kind,
                save: { name: destination, preset },
                remove: rename ? name : undefined,
                settings: changeName(settings, kind, destination, rename ? name : undefined),
            },
            rename ? 'Renamed.' : 'Saved.',
        );
    }

    async function remove() {
        const settings = connection.settings;
        if (!settings || !confirm('Delete “' + name + '”? Your current settings will stay in use.')) return;
        await commit({ apiId: kind, remove: name, settings: changeName(settings, kind, '', name) }, 'Deleted.');
    }

    async function restore() {
        const result = await api('POST /api/presets/restore', { body: { apiId: kind, name } });
        if (!result.isDefault) {
            error = 'There is no bundled version of this ' + noun + '.';
            return;
        }
        if (confirm('Replace “' + name + '” with the bundled version?')) {
            await commit(
                { apiId: kind, save: { name, preset: checkedFile(kind, result.preset) } },
                'Restored. Apply to use it.',
            );
        }
    }

    function filterPrivate(file: Fields) {
        const keys = privateFields.filter((key) => file[key]);
        if (
            keys.length &&
            !confirm(
                'Include private connection fields? These can contain passwords and headers. Cancel to leave them out.\n\n' +
                    keys.join(', '),
            )
        ) {
            for (const key of privateFields) delete file[key];
        }
        return file;
    }

    async function importFile(file: File) {
        const data: unknown = JSON.parse(await file.text());
        const bundle = fields(data);
        const change: PresetChange = { apiId: kind };
        if (!writing && bundle.srw && confirm('Import the reply prefix and its visibility?')) {
            const prefix = replyPrefix.parse(bundle.srw);
            const settings = connection.settings!;
            change.settings = {
                ...settings,
                power_user: {
                    ...settings.power_user,
                    user_prompt_bias: prefix.value,
                    show_user_prompt_bias: prefix.show,
                },
            };
        }
        if (
            writing ||
            (!bundle.srw && !bundle.reasoning) ||
            (bundle.reasoning && confirm('Import the reasoning template?'))
        ) {
            const preset = checkedFile(kind, writing ? data : (bundle.reasoning ?? data));
            const target = writing ? file.name.replace(/\.[^.]+$/, '') : string(preset.name);
            if (!validName(target) || (files.has(target) && !confirm('Overwrite “' + target + '”?'))) return;
            change.save = { name: target, preset: writing ? filterPrivate(preset) : preset };
        }
        if (change.save || change.settings)
            await commit(change, change.save ? 'Imported. Apply to use it.' : 'Reply prefix imported.');
    }

    function download() {
        let data: Fields;
        if (writing) {
            if (!selected) return;
            data = includeConnection ? filterPrivate({ ...selected }) : withoutConnection(selected);
        } else {
            data = {};
            if (includeTemplate) data.reasoning = selected;
            if (includePrefix)
                data.srw = { value: formatting.user_prompt_bias, show: formatting.show_user_prompt_bias };
            if (!includePrefix && selected) data = selected;
        }
        downloadFile(
            (writing || includeTemplate ? name : 'Reply prefix') + '.json',
            new Blob([JSON.stringify(data, null, 4)], { type: 'application/json' }),
        );
    }
</script>

<button class="chat-option text-soft" onclick={close} disabled={working}><ArrowLeft size={16} /> Writing</button>
<fieldset disabled={busy} class="min-w-0 space-y-3 pb-3 disabled:opacity-70">
    <label class="block font-semibold">
        {writing ? 'Writing preset' : 'Reasoning template'}
        <select class="field font-normal" bind:value={name} onchange={() => (error = '')}>
            <option value="" disabled>Choose a {noun}</option>
            {#each names as item (item)}<option value={item}>{item}</option>{/each}
        </select>
    </label>
    {#if writing}
        <label class="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" class="accent-accent" bind:checked={bind} />Use the connection saved in the preset
        </label>
        {#if bind !== connection.bindPreset}
            <button class="chat-option text-accent" onclick={() => run(saveBinding)}>
                Save preference without applying
            </button>
        {/if}
        {#if bind && isRetiredChatSource(source)}
            <p class="text-sm text-soft">CometAPI was removed. Your connection will stay the same.</p>
        {:else if bind && selected}
            <p class="text-sm text-soft wrap-anywhere">
                {isSource(source) ? providers[source] : 'Current provider'}{source === 'custom' && selected.custom_url
                    ? ' · ' + string(selected.custom_url)
                    : ''}
                {#if selected.reverse_proxy}· Proxy {string(selected.reverse_proxy)}{/if}
            </p>
        {/if}
    {:else if selected}
        <p class="rounded-xl border border-edge p-3 font-mono text-sm whitespace-pre-wrap wrap-anywhere">
            {string(selected.prefix)}<span class="text-soft">Reasoning</span>{string(selected.suffix)}{string(
                selected.separator,
            )}Reply
        </p>
    {/if}
    <button class="primary w-full" disabled={!selected} onclick={() => run(apply)}>
        <Check size={16} />Apply {noun}
    </button>
    <p class="text-[13px] text-soft">
        Applying replaces the current {writing ? 'writing settings' : 'reasoning format'} across chats.
    </p>
    <div class="grid grid-cols-2 gap-2 border-t border-edge pt-3">
        <button
            class="chat-option justify-center border border-edge"
            disabled={!selected}
            onclick={() => run(() => save('update'))}
        >
            Update {noun}
        </button>
        <button class="chat-option justify-center border border-edge" onclick={() => run(() => save('copy'))}>
            Save as
        </button>
        <button class="chat-option justify-center" disabled={!selected} onclick={() => run(() => save('rename'))}>
            Rename
        </button>
        <button class="chat-option justify-center text-accent" disabled={!selected} onclick={() => run(remove)}>
            Delete
        </button>
    </div>
    <div class="border-t border-edge pt-3 text-sm">
        <h4 class="font-medium">Import and export</h4>
        {#if writing}
            <label class="flex min-h-11 items-center gap-2">
                <input type="checkbox" class="accent-accent" bind:checked={includeConnection} />Include connection in
                export
            </label>
        {:else}
            <label class="flex min-h-11 items-center gap-2">
                <input type="checkbox" class="accent-accent" bind:checked={includeTemplate} />Include selected template
            </label>
            <label class="flex min-h-11 items-center gap-2">
                <input type="checkbox" class="accent-accent" bind:checked={includePrefix} />Include current reply prefix
            </label>
        {/if}
        <input
            hidden
            type="file"
            accept=".json,.settings"
            bind:this={input}
            onchange={() => {
                const file = input.files?.[0];
                input.value = '';
                if (file) void run(() => importFile(file));
            }}
        />
        <div class="grid grid-cols-2 gap-2">
            <button class="chat-option justify-center border border-edge" onclick={() => input.click()}>
                <Upload size={16} />Import
            </button>
            <button
                class="chat-option justify-center border border-edge"
                disabled={writing ? !selected : includeTemplate ? !selected : !includePrefix}
                onclick={download}
            >
                <Download size={16} />Export
            </button>
        </div>
    </div>
    <button class="chat-option justify-center text-soft" disabled={!selected} onclick={() => run(restore)}>
        Restore bundled {noun}
    </button>
</fieldset>
{#if connection.stale}
    <p role="alert">{error || 'Settings changed in another tab.'}</p>
    <button class="primary mt-3 w-full" onclick={() => connection.load()}>Reload settings</button>
{:else if error}
    <p role="alert" class="text-accent">{error}</p>
{:else if connection.generating}
    <p role="status">Wait for the reply to finish.</p>
{/if}
