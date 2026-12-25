<script lang="ts">
    import ArrowDownAZ from '@lucide/svelte/icons/arrow-down-a-z';
    import ArrowDownZA from '@lucide/svelte/icons/arrow-down-z-a';
    import ChevronDown from '@lucide/svelte/icons/chevron-down';
    import Download from '@lucide/svelte/icons/download';
    import Pencil from '@lucide/svelte/icons/pencil';
    import Plus from '@lucide/svelte/icons/plus';
    import Search from '@lucide/svelte/icons/search';
    import Upload from '@lucide/svelte/icons/upload';
    import X from '@lucide/svelte/icons/x';
    import { Dialog } from 'bits-ui';
    import { onMount, untrack } from 'svelte';
    import { toast } from 'svelte-sonner';
    import { VList } from 'virtua/svelte';
    import type { Settings, PersonaData } from '../../shared/contracts/settings.ts';
    import type { Character } from './characters.ts';
    import type { Connection } from './connection.svelte.ts';
    import type { ChatSession } from './chat-session.svelte.ts';
    import { editedAvatars, portrait, type Target } from './chat.ts';
    import { fetchAttachment } from './api.ts';
    import { string } from './fields.ts';
    import { bindPersona, connected, library, linkFor, personaSettings, savedPersonas } from './personas.ts';
    import { avatarImage, deleteAvatar, listAvatars, uploadAvatar } from './persona-images.ts';
    import { backupPersonas, restorePersonas } from './persona-backup.ts';
    import Portrait from './Portrait.svelte';
    import PersonaEditor, { type Changes, type Editing } from './PersonaEditor.svelte';

    let {
        connection,
        session,
        target,
        card,
        close,
    }: {
        connection: Connection;
        session?: Promise<ChatSession>;
        target?: Target;
        card?: Character;
        close: () => void;
    } = $props();

    const opened = untrack(() => session);
    const link = untrack(() => linkFor(target));
    let chat = $state.raw<ChatSession>();
    let baseline = $state.raw<Settings>();
    let data = $state.raw<PersonaData>();
    let avatars = $state.raw<string[]>([]);
    let editing = $state.raw<Editing | undefined>(untrack(() => (card ? { card } : undefined)));
    // The picture can succeed before settings fail. Reuse it for retries of this draft.
    let uploaded: { id: string; photo?: File } | undefined;
    let locked = $state<string>();
    let query = $state('');
    let busy = $state(false);
    let error = $state('');
    const stale = $derived(connection.stale || opened !== session || (baseline && baseline !== connection.settings));
    const blocked = $derived(
        !!(busy || stale || connection.loading || connection.pending || chat?.pending || chat?.saveError),
    );
    const power = $derived(baseline?.power_user);
    const current = $derived(connection.userAvatar);
    const descending = $derived(power?.persona_sort_order === 'desc');
    const names = $derived.by(() => {
        // A picture without settings must still be eligible for a backup restore.
        const names = { ...data?.personas };
        for (const id of avatars) names[id] ||= '[Unnamed Persona]';
        return names;
    });
    const results = $derived.by(() => {
        if (!data) return [];
        const { persona_descriptions } = data;
        const term = query.trim().toLowerCase();
        return Object.keys(names)
            .filter(
                (id) =>
                    !term ||
                    [names[id], persona_descriptions[id]?.title, persona_descriptions[id]?.description, id].some(
                        (text) => text?.toLowerCase().includes(term),
                    ),
            )
            .sort((a, b) => (descending ? -1 : 1) * names[a].localeCompare(names[b]));
    });

    onMount(() => {
        const controller = new AbortController();
        async function open() {
            try {
                await connection.loading;
                chat = await opened;
                avatars = await listAvatars(controller.signal);
                if (!connection.settings) throw new Error();
                baseline = connection.settings;
                if (chat?.metadata) locked = string(chat.metadata.persona);
                data = library(baseline);
            } catch {
                error = 'Could not load personas. Reopen this panel or restore settings from a backup.';
            }
        }
        void open();
        return () => controller.abort();
    });

    function edit(value?: Editing) {
        uploaded = undefined;
        editing = value;
        error = '';
    }

    async function run(task: (base: Settings, next: PersonaData) => Promise<void>) {
        connection.checkTab();
        if (blocked || !baseline || !data) return;
        error = '';
        busy = true;
        try {
            await task(baseline, savedPersonas(baseline));
        } catch (e) {
            error = e instanceof Error ? e.message : 'Could not save your personas.';
        } finally {
            busy = false;
        }
    }

    async function commit(
        base: Settings,
        next: PersonaData,
        active?: string,
        lock = locked,
        preferences?: Record<string, unknown>,
    ) {
        const settings = personaSettings(base, next, active);
        if (preferences) Object.assign(settings.power_user!, preferences);
        const switched = active && next.personas[active] && (active !== current || base.username !== settings.username);
        if (opened !== session || !(await connection.savePreferences(base, settings)))
            throw new Error(
                uploaded
                    ? 'Picture saved. Retry to save the persona settings.'
                    : 'Could not save the persona settings. Check your connection before trying again.',
            );
        baseline = connection.settings;
        data = library(settings);
        if (chat && lock !== undefined) {
            await chat.updatePersona(lock, switched ? string(base.username) : undefined);
            locked = string(chat.metadata?.persona);
        }
    }

    function use(id: string) {
        void run(async (base, next) => {
            const name = next.personas[id];
            const lock = name && power?.persona_auto_lock && locked !== undefined ? id : locked;
            await commit(base, next, id, lock);
            if (power?.persona_show_notifications !== false)
                toast.success(name ? 'Now writing as ' + name : 'Picture selected');
            close();
        });
    }

    function save(changes: Changes) {
        const draft = editing;
        if (!draft) return;
        void run(async (base, next) => {
            const { name, profile, photo, isDefault, linked } = changes;
            let id = draft.id ?? uploaded?.id;
            if (!id || !avatars.includes(id) || photo !== uploaded?.photo) {
                const image =
                    photo ??
                    (draft.card
                        ? await (await fetchAttachment(portrait(draft.card.avatar))).blob()
                        : await avatarImage(draft.copy));
                const saved = await uploadAvatar(image, id);
                if (id && id !== saved)
                    throw new Error('The saved picture has a different filename. Check your personas.');
                id = saved;
                uploaded = { id, photo };
                editedAvatars.set(id, Date.now());
                if (!avatars.includes(id)) avatars = [...avatars, id];
            }
            next.personas[id] = name;
            next.persona_descriptions[id] = profile;
            if (link && linked !== connected(profile, link))
                bindPersona(next, id, link, linked, !!power?.persona_allow_multi_connections);
            if (isDefault) next.default_persona = id;
            else if (next.default_persona === id) next.default_persona = null;
            const lock = changes.locked ? id : locked === id ? '' : locked;
            const active = id === current || (changes.locked && locked !== id) ? id : undefined;
            await commit(base, next, active, lock);
            edit();
            query = '';
            toast.success('Persona saved');
        });
    }

    function remove(id: string) {
        void run(async (base, next) => {
            delete next.personas[id];
            delete next.persona_descriptions[id];
            if (next.default_persona === id) next.default_persona = null;
            const fallback =
                next.default_persona && next.personas[next.default_persona] && avatars.includes(next.default_persona)
                    ? next.default_persona
                    : avatars.find((item) => next.personas[item]);
            if (current === id && !fallback)
                throw new Error('Add another persona with a picture before deleting this one.');
            await commit(base, next, current === id ? fallback : undefined, locked === id ? '' : locked);
            edit();
            if (avatars.includes(id)) {
                try {
                    await deleteAvatar(id);
                    avatars = avatars.filter((item) => item !== id);
                } catch {
                    error = 'Persona removed, but the picture could not be deleted. It may reappear without a name.';
                }
            }
        });
    }

    function restore(file: File) {
        void run(async (base, next) => {
            const images = await listAvatars();
            const restored = await restorePersonas(file, next, images);
            if (restored.missing.length) {
                const placeholder = await avatarImage();
                for (const name of restored.missing) {
                    if ((await uploadAvatar(placeholder, name)) !== name)
                        throw new Error('Could not restore a portrait.');
                    images.push(name);
                }
            }
            const activate = !next.personas[current] && restored.data.personas[current];
            await commit(base, restored.data, activate ? current : undefined);
            avatars = images;
            query = '';
            toast.success(
                'Restored personas. ' +
                    restored.skipped +
                    ' items skipped, ' +
                    restored.missing.length +
                    ' placeholder pictures.',
            );
        });
    }

    function change(key: string, value: boolean | string) {
        void run((base, next) => commit(base, next, undefined, locked, { [key]: value }));
    }
    function sync() {
        void run(async (base, next) => {
            await chat?.syncPersona(current, next.personas[current] || string(base.username) || 'User');
            close();
        });
    }
    function dismiss() {
        if (!busy) close();
    }
</script>

<svelte:window
    onbeforeunload={(event) => {
        if (busy || editing) event.preventDefault();
    }}
/>
<Dialog.Root
    open
    onOpenChange={(open) => {
        if (!open) dismiss();
    }}
>
    <Dialog.Portal>
        <Dialog.Overlay class="fixed inset-0 z-30 bg-black/55" />
        <Dialog.Content
            class="fixed top-1/2 left-1/2 z-30 flex max-h-[92dvh] w-[min(30rem,94vw)] -translate-1/2 flex-col overflow-hidden rounded-2xl border border-edge bg-glass text-sm shadow-xl backdrop-blur-md"
            onInteractOutside={(event) => {
                if (busy || editing) event.preventDefault();
            }}
            onEscapeKeydown={(event) => {
                if (busy || editing) {
                    event.preventDefault();
                    if (!busy) edit();
                }
            }}
        >
            <div class="mx-5 flex min-h-14 shrink-0 items-center gap-2 border-b border-edge">
                <Dialog.Title class="grow text-base font-semibold">Your personas</Dialog.Title>
                <button class="drawer-action -mr-2" aria-label="Close personas" disabled={busy} onclick={dismiss}>
                    <X size={19} />
                </button>
            </div>
            <Dialog.Description class="sr-only">Choose who you write as, or edit your personas.</Dialog.Description>
            {#if stale}
                <p class="px-5 py-3 text-accent" role="alert">
                    Chat or settings changed. Close this panel and reload before editing.
                </p>
            {:else if chat?.saveError}
                <p class="px-5 py-3 text-accent" role="alert">Retry the chat save before changing personas.</p>
            {:else if error}
                <p class="px-5 py-3 wrap-anywhere text-accent" role="alert">{error}</p>
            {/if}
            {#if !data}
                {#if !error}<p class="p-5" role="status">Loading personas…</p>{/if}
            {:else if editing}
                {#key editing}
                    <PersonaEditor
                        {editing}
                        {data}
                        {target}
                        lock={locked}
                        books={connection.worldNames}
                        {current}
                        multiple={!!power?.persona_allow_multi_connections}
                        busy={blocked}
                        {save}
                        cancel={() => edit()}
                        duplicate={(copy) => edit({ copy })}
                        {remove}
                        sync={
                            data.personas[current] && chat?.metadata && chat.messages.some((row) => row.is_user)
                                ? sync
                                : undefined
                        }
                    />
                {/key}
            {:else}
                <div class="flex min-h-0 flex-col gap-3 px-5 py-4">
                    <div class="flex items-center gap-1">
                        <label class="relative min-w-0 grow">
                            <Search class="absolute top-1/2 left-3 -translate-y-1/2 text-soft" size={17} />
                            <input
                                type="search"
                                class="field mt-0 pl-10 text-base sm:text-sm"
                                aria-label="Search personas"
                                placeholder="Search personas"
                                bind:value={query}
                            />
                        </label>
                        <button
                            class="drawer-action shrink-0 sm:size-10"
                            aria-label="Sort personas"
                            title="Reverse name order"
                            disabled={blocked}
                            onclick={() => change('persona_sort_order', descending ? 'asc' : 'desc')}
                        >
                            {#if descending}<ArrowDownZA size={18} />{:else}<ArrowDownAZ size={18} />{/if}
                        </button>
                        <button
                            class="drawer-action shrink-0 text-accent sm:size-10"
                            aria-label="New persona"
                            title="New persona"
                            disabled={blocked}
                            onclick={() => edit({})}
                        >
                            <Plus size={20} />
                        </button>
                    </div>
                    {#if results.length}
                        <VList
                            data={results}
                            class="min-h-16 shrink"
                            style={'height:' + Math.min(results.length * 76, 352) + 'px'}
                        >
                            {#snippet children(id)}
                                {const name = $derived(names[id])}
                                {const profile = $derived(data?.persona_descriptions[id])}
                                <div
                                    class={[
                                        'flex min-h-[76px] items-center gap-2 rounded-xl px-2',
                                        current === id && 'bg-accent/8',
                                    ]}
                                >
                                    <button
                                        class="flex min-w-0 grow items-center gap-3 py-2 text-left disabled:opacity-70"
                                        aria-label={'Use ' + name}
                                        title={id}
                                        disabled={blocked || !avatars.includes(id)}
                                        onclick={() => use(id)}
                                    >
                                        <Portrait src={portrait(id, true)} {name} size="size-11" />
                                        <span class="min-w-0">
                                            <span class="block truncate font-medium">{name}</span>
                                            {#if profile?.title}
                                                <span class="block truncate text-[13px] text-soft">
                                                    {profile.title}
                                                </span>
                                            {/if}
                                            <span class="flex flex-wrap gap-x-2 text-xs text-accent">
                                                {#if id === current}<span>Current</span>{/if}
                                                {#if id === locked}<span>Locked</span>{/if}
                                                {#if link && profile && connected(profile, link)}
                                                    <span>Connected</span>
                                                {/if}
                                                {#if id === data?.default_persona}<span>Default</span>{/if}
                                                {#if !avatars.includes(id)}
                                                    <span>Missing photo · edit to restore</span>
                                                {/if}
                                            </span>
                                        </span>
                                    </button>
                                    <button
                                        class="drawer-action shrink-0"
                                        aria-label={'Edit ' + name}
                                        title="Edit persona"
                                        disabled={blocked}
                                        onclick={() => edit({ id })}
                                    >
                                        <Pencil size={16} />
                                    </button>
                                </div>
                            {/snippet}
                        </VList>
                    {:else}
                        <p class="py-4 text-soft">No matching personas.</p>
                    {/if}
                    <details class="group max-h-[36dvh] shrink-0 overflow-y-auto border-t border-edge">
                        <summary class="flex min-h-11 cursor-pointer items-center justify-between font-medium">
                            Defaults and backups <ChevronDown size={16} class="group-open:rotate-180" />
                        </summary>
                        {#each
                            [
                                ['persona_show_notifications', 'Announce switches'],
                                ['persona_allow_multi_connections', 'Allow multiple personas per character'],
                                ['persona_auto_lock', 'Lock each choice to the open chat'],
                            ] as [key, label] (key)
                        }
                            <label class="chat-option px-0">
                                <input
                                    type="checkbox"
                                    class="accent-accent"
                                    disabled={blocked}
                                    checked={!!(power?.[key] ?? key === 'persona_show_notifications')}
                                    onchange={(e) => change(key, e.currentTarget.checked)}
                                />{label}
                            </label>
                        {/each}
                        <p class="mt-2 text-[13px] text-soft">
                            Backups include persona settings without pictures. Restore merges missing entries, uses the
                            saved default and fills missing pictures with a placeholder.
                        </p>
                        <div class="mt-2 flex gap-2">
                            <button class="chat-option" disabled={blocked} onclick={() => data && backupPersonas(data)}>
                                <Download size={16} />Back up
                            </button>
                            <label class="chat-option relative cursor-pointer focus-within:outline-2">
                                <Upload size={16} />Restore
                                <input
                                    class="absolute inset-0 size-full cursor-pointer opacity-0"
                                    disabled={blocked}
                                    type="file"
                                    aria-label="Restore personas"
                                    accept=".json"
                                    onchange={(e) => {
                                        const file = e.currentTarget.files?.[0];
                                        if (file) restore(file);
                                        e.currentTarget.value = '';
                                    }}
                                />
                            </label>
                        </div>
                    </details>
                </div>
            {/if}
        </Dialog.Content>
    </Dialog.Portal>
</Dialog.Root>
