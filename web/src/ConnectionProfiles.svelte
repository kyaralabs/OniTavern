<script lang="ts">
    import ArrowLeft from '@lucide/svelte/icons/arrow-left';
    import Check from '@lucide/svelte/icons/check';
    import ChevronDown from '@lucide/svelte/icons/chevron-down';
    import Pencil from '@lucide/svelte/icons/pencil';
    import Plus from '@lucide/svelte/icons/plus';
    import RefreshCw from '@lucide/svelte/icons/refresh-cw';
    import Trash2 from '@lucide/svelte/icons/trash-2';
    import { untrack } from 'svelte';
    import { newIntegrity as newId } from './chat.ts';
    import type { Connection } from './connection.svelte.ts';
    import {
        applyProfile,
        capture,
        commands,
        describe,
        editProfile,
        included,
        labels,
        profileKey,
        type Command,
        withProfiles,
        type Profile,
        type ProfileChange,
        type readProfiles,
    } from './connection-profiles.ts';
    import { providers } from './providers.ts';

    let {
        connection,
        profiles,
        avatar,
        close,
    }: {
        connection: Connection;
        profiles: ReturnType<typeof readProfiles>;
        avatar?: string;
        close: () => void;
    } = $props();

    const list = $derived(profiles?.profiles ?? []);
    const active = $derived(profiles?.selectedProfile);
    let id = $state(untrack(() => active ?? ''));
    const selected = $derived(list.find((item) => item.id === id));
    const recorded = $derived(commands.filter((key) => selected && included(selected, key) !== undefined));
    const main = $derived(
        recorded.filter((key) => ['api', 'model', 'preset', 'api-url', 'proxy', 'secret-id'].includes(key)),
    );
    const other = $derived(recorded.filter((key) => !main.includes(key)));
    const current = $derived(capture(connection));
    const busy = $derived(!!connection.pending || connection.generating || connection.stale || connection.savingKey);
    let editor = $state<'new' | 'edit'>();
    const choices = $derived(
        commands.filter(
            (key) =>
                included(current, key) !== undefined ||
                key === 'secret-id' ||
                (editor === 'edit' && (selected?.[key] !== undefined || selected?.exclude?.includes(key))),
        ),
    );
    let name = $state('');
    let exclude = $state<string[]>([]);
    let notice = $state('');
    let error = $state('');

    function reset() {
        editor = undefined;
        error = notice = connection.error = '';
    }

    function edit(item?: Profile) {
        reset();
        editor = item ? 'edit' : 'new';
        exclude = [...(item?.exclude ?? [])];
        const suggestion = [providers[connection.baseline.source], current.model].filter(Boolean).join(' · ');
        name = item?.name ?? suggestion;
        for (let i = 2; !item && list.some((entry) => entry.name === name); i++) name = suggestion + ' (' + i + ')';
    }

    async function commit(change: ProfileChange, next: string, message: string) {
        error = notice = '';
        if (!(await connection.saveConfiguration(change))) {
            error = connection.error || 'Could not save your changes.';
            return;
        }
        reset();
        id = next;
        notice = message;
    }

    function save(update: boolean) {
        const creating = editor === 'new';
        const item = creating ? { id: newId(), name: '' } : selected;
        if (!item) return;
        const title = editor ? name.trim() : item.name;
        if (!title || title === '<None>' || list.some((entry) => entry.id !== item.id && entry.name === title)) {
            error = 'Enter a unique profile name.';
            return;
        }
        const excluded = editor ? [...exclude] : (item.exclude ?? []);
        if (update && !connection.source) {
            error = 'Save a supported connection first.';
            return;
        }
        if (
            update &&
            !creating &&
            !confirm('Replace the included settings in “' + title + '” with your current settings?')
        )
            return;
        if (
            update &&
            !excluded.includes('secret-id') &&
            !(profileKey(connection.baseline) in (connection.keys ?? {}))
        ) {
            error = 'Could not load keys. Reload or exclude the key before saving.';
            return;
        }
        const replacement = editProfile(item, title, excluded, update ? current : undefined);
        const entries = creating
            ? [...list, replacement]
            : list.map((entry) => (entry.id === item.id ? replacement : entry));
        const change = withProfiles(connection.settings!, entries, creating ? item.id : (active ?? null));
        void commit(change, item.id, creating ? 'Profile created' : update ? 'Profile updated' : 'Profile saved');
    }

    function remove(item: Profile) {
        if (!confirm('Delete “' + item.name + '”? Your connection settings will stay the same.')) return;
        const entries = list.filter((entry) => entry.id !== item.id);
        const next = active === item.id ? null : (active ?? null);
        void commit(withProfiles(connection.settings!, entries, next), next ?? '', 'Profile deleted');
    }

    function apply(item: Profile) {
        notice = '';
        try {
            void commit(applyProfile(connection, item, avatar), item.id, 'Profile applied');
        } catch (reason) {
            error =
                reason instanceof Error && reason.constructor === Error
                    ? reason.message
                    : 'Could not read the saved settings. Check the profile and its presets.';
        }
    }
</script>

{#snippet rows(item: Profile, keys: Command[])}
    <dl class="divide-y divide-edge px-3 text-sm">
        {#each keys as key (key)}
            {const value = $derived(included(item, key) ?? '')}
            <div class="flex flex-wrap justify-between gap-x-3 gap-y-1 py-2.5">
                <dt class="text-soft">{labels[key]}</dt>
                <dd class="min-w-0 wrap-anywhere">
                    {#if key === 'additional-parameters' && value}
                        <details>
                            <summary class="cursor-pointer text-accent">View overrides</summary>
                            <pre class="mt-1 text-xs whitespace-pre-wrap">{value}</pre>
                        </details>
                    {:else}
                        {describe(connection, key, value)}
                    {/if}
                </dd>
            </div>
        {/each}
    </dl>
{/snippet}

<button
    class="chat-option text-soft"
    disabled={!!connection.pending}
    onclick={() => {
        if (!editor) close();
        reset();
    }}
>
    <ArrowLeft size={16} /> {editor ? 'Profiles' : 'Connection'}
</button>
<fieldset class="min-w-0 space-y-3 pb-3 disabled:opacity-70" disabled={busy}>
    {#if !profiles}
        <p role="alert">
            Could not read the saved profiles. Set up a connection in AI or restore settings from a backup.
        </p>
    {:else if editor}
        {const creating = $derived(editor === 'new')}
        <h3 class="font-semibold">{creating ? 'New profile' : 'Edit profile'}</h3>
        <label class="block">
            Profile name
            <input class="field" autocomplete="off" bind:value={name} />
        </label>
        <p class="text-sm text-soft">
            {creating
                ? 'Save the current connection and writing settings together.'
                : 'Saving keeps the recorded values. Update to capture your current settings.'}
        </p>
        <details class="group rounded-xl border border-edge">
            <summary class="flex min-h-12 cursor-pointer items-center justify-between px-3 font-medium">
                Included settings <ChevronDown size={16} class="group-open:rotate-180" />
            </summary>
            {#each choices as key (key)}
                {const value = $derived(included(creating ? current : (selected ?? {}), key))}
                <label class="flex min-h-11 cursor-pointer items-center gap-3 border-t border-edge px-3 py-2 text-sm">
                    <input
                        type="checkbox"
                        class="accent-accent"
                        checked={!exclude.includes(key)}
                        onchange={(e) =>
                            (exclude = e.currentTarget.checked
                                ? exclude.filter((entry) => entry !== key)
                                : [...exclude, key])
                        }
                    />
                    <span class="min-w-0">
                        {labels[key]}
                        {#if !exclude.includes(key)}
                            <span class="block text-xs wrap-anywhere text-soft">
                                {value === undefined ? 'When available' : describe(connection, key, value)}
                            </span>
                        {/if}
                    </span>
                </label>
            {/each}
        </details>
        <button class="primary w-full" onclick={() => save(creating)}>
            {creating ? 'Create profile' : 'Save profile'}
        </button>
        {#if !creating && selected}
            <button class="chat-option justify-center" onclick={() => save(true)}>Save and update</button>
            <button class="chat-option justify-center text-soft" onclick={() => selected && remove(selected)}>
                <Trash2 size={16} /> Delete profile
            </button>
        {/if}
    {:else}
        <div class="flex items-center justify-between gap-2">
            <h3 class="font-semibold">Profiles</h3>
            <button class="chat-option w-auto text-accent" onclick={() => edit()}>
                <Plus size={16} /> New profile
            </button>
        </div>
        {#if list.length}
            <select class="field mt-0" aria-label="Connection profile" bind:value={id} onchange={reset}>
                <option value="">{active ? 'No profile' : 'Choose a profile'}</option>
                {#each [...list].sort((a, b) => a.name.localeCompare(b.name)) as item (item.id)}
                    <option value={item.id}>{item.name}</option>
                {/each}
            </select>
            {#if selected}
                {#key id}
                    <div class="rounded-xl border border-edge">
                        {#if main.length}{@render rows(selected, main)}{/if}
                        {#if other.length}
                            <details class={['group', !!main.length && 'border-t border-edge']}>
                                <summary
                                    class="flex min-h-11 cursor-pointer items-center justify-between px-3 text-sm font-medium"
                                >
                                    {main.length ? 'Other settings' : 'Saved settings'} · {other.length}
                                    <ChevronDown size={16} class="group-open:rotate-180" />
                                </summary>
                                {@render rows(selected, other)}
                            </details>
                        {:else if !main.length}
                            <p class="p-3 text-sm text-soft">No settings recorded yet.</p>
                        {/if}
                    </div>
                {/key}
                <p class="text-[13px] text-soft">
                    Applies across chats.
                    {#if recorded.includes('preset') && connection.bindPreset}
                        A writing preset can also change the connection.
                    {/if}
                    {#if recorded.includes('regex-preset')}
                        The regex preset also updates scripts in the writing preset and open character.
                    {/if}
                </p>
                <button class="primary w-full" onclick={() => selected && apply(selected)}>
                    {#if active === id}<RefreshCw size={16} /> Reload profile{:else}Use profile{/if}
                </button>
                <div class="flex gap-2">
                    <button class="chat-option justify-center border border-edge" onclick={() => edit(selected)}>
                        <Pencil size={15} /> Edit
                    </button>
                    <button class="chat-option justify-center border border-edge" onclick={() => save(true)}>
                        Update profile
                    </button>
                </div>
            {:else if active}
                <p class="text-sm text-soft">Clear the selection and keep your current settings.</p>
                <button
                    class="primary w-full"
                    onclick={() => commit(withProfiles(connection.settings!, list, null), '', 'Selection cleared')}
                >
                    Clear selection
                </button>
            {:else}
                <p class="text-sm text-soft">Choose a profile to inspect its settings before switching.</p>
            {/if}
        {:else}
            <p class="text-sm text-soft">
                Save a provider, model and writing settings together so you can switch them in one step.
            </p>
        {/if}
    {/if}
</fieldset>
{#if connection.stale}
    <p role="alert">{error || 'Settings changed. Reload before editing profiles.'}</p>
    <button class="primary mt-3 w-full" onclick={() => connection.load()}>Reload settings</button>
{:else if error}
    <p role="alert" class="text-sm text-accent">{error}</p>
{:else if notice}
    <p role="status" class="flex items-center justify-center gap-1.5 text-sm">
        <Check size={16} class="text-accent" />{notice}
    </p>
{/if}
