<script lang="ts">
    import ArrowDown from '@lucide/svelte/icons/arrow-down';
    import ArrowUp from '@lucide/svelte/icons/arrow-up';
    import Ellipsis from '@lucide/svelte/icons/ellipsis';
    import Plus from '@lucide/svelte/icons/plus';
    import Upload from '@lucide/svelte/icons/upload';
    import X from '@lucide/svelte/icons/x';
    import { Dialog, DropdownMenu } from 'bits-ui';
    import { onMount, tick, untrack } from 'svelte';
    import { VList } from 'virtua/svelte';
    import type { Settings } from '../../shared/contracts/settings.ts';
    import type { RegexScript } from '#shared/regex.ts';
    import { newIntegrity, type Target } from './chat.ts';
    import type { ChatSession } from './chat-session.svelte.ts';
    import type { Connection } from './connection.svelte.ts';
    import { loadCommandChat } from './commands.ts';
    import { downloadFile } from './download.ts';
    import { regexEnabled, permission, type Scope } from './regex-script.ts';
    import {
        importScripts,
        invalidScript,
        originalScript,
        locations,
        readScripts,
        saveRegex,
        scopes,
        type RegexEdit,
    } from './regex-settings.ts';
    import type { MacroContext } from './solo.ts';
    import RegexForm from './RegexForm.svelte';
    import RegexPresets from './RegexPresets.svelte';
    import RegexTest from './RegexTest.svelte';

    let {
        connection,
        target,
        settings,
        session,
        close,
    }: {
        connection: Connection;
        target?: Target;
        settings: Settings;
        session?: Promise<ChatSession>;
        close: () => void;
    } = $props();

    let base = $state.raw(untrack(() => settings));
    const original = untrack(() => target);
    let chat = $state.raw<ChatSession>();
    let solo = $state.raw<MacroContext>();
    const card = $derived(original?.avatar ? solo?.card : undefined);
    let lists = $state.raw<ReturnType<typeof readScripts>>();
    let scope = $state<Scope>('global');
    let query = $state('');
    let bulk = $state(false);
    let selected = $state<number[]>([]);
    let editing = $state.raw<{ index: number; source: RegexScript }>();
    let busy = $state(false);
    let error = $state('');
    let file = $state<HTMLInputElement>();
    let form = $state<RegexForm>();
    let container = $state<HTMLDivElement | null>(null);
    const enabled = $derived(regexEnabled(base));
    const stale = $derived(base !== settings || target !== original || connection.stale);
    const list = $derived(lists?.[scope] ?? []);
    const term = $derived(query.trim().toLowerCase());
    const results = $derived(
        list
            .map((script, index) => ({ script, index }))
            .filter(({ script }) => script.scriptName.toLowerCase().includes(term)),
    );
    const source = $derived(scope === 'preset' ? connection.presetName : card?.name);
    const all = $derived(scopes.flatMap((key) => lists?.[key] ?? []));
    const labels = $derived(
        scopes.flatMap((key) => lists?.[key].map(() => ({ name: locations[key], allowed: allowed(key) })) ?? []),
    );

    function allowed(key: Scope) {
        return (
            key === 'global' ||
            permission(base, key, key === 'preset' ? connection.presetName : (card?.avatar ?? '')).allowed
        );
    }

    onMount(() => {
        const controller = new AbortController();
        async function start() {
            chat = await session;
            solo = await loadCommandChat(
                original ?? { file: 'Temporary chat' },
                base,
                structuredClone(chat?.metadata ?? {}),
                connection.models,
                controller.signal,
            );
            lists = readScripts(base, card);
        }
        void start().catch(() => (error = 'Could not load scripts. Check the active chat and script files.'));
        return () => controller.abort();
    });

    function dismiss() {
        if (!busy && (!form?.dirty() || confirm('Discard changes to this script?'))) close();
    }

    function choose(next: Scope) {
        scope = next;
        query = error = '';
        bulk = false;
        selected = [];
    }

    async function save(edit: RegexEdit) {
        if (stale || busy) return false;
        error = '';
        busy = true;
        try {
            await saveRegex(connection, base, card, edit);
            base = connection.settings ?? base;
            lists = readScripts(base, card);
            editing = undefined;
            selected = [];
            return true;
        } catch (reason) {
            error = reason instanceof Error ? reason.message : 'Could not save your scripts.';
            return false;
        } finally {
            busy = false;
        }
    }

    function edit(index = -1, copy?: RegexScript) {
        error = '';
        const source = copy
            ? { ...copy, id: newIntegrity(), scriptName: copy.scriptName + ' copy' }
            : (list[index] ?? {
                  id: newIntegrity(),
                  scriptName: '',
                  findRegex: '',
                  replaceString: '',
                  trimStrings: [],
                  placement: [1],
                  disabled: false,
                  markdownOnly: true,
                  promptOnly: false,
                  runOnEdit: true,
                  substituteRegex: 0,
                  minDepth: null,
                  maxDepth: null,
              });
        editing = { index, source };
        void tick().then(() => {
            if (!container) return;
            container.scrollTop = 0;
            container.querySelector<HTMLInputElement>('form input')?.focus({ preventScroll: true });
        });
    }

    async function store(script: RegexScript) {
        if (!editing) return;
        const next: RegexScript[] = [...list];
        next[editing.index < 0 ? list.length : editing.index] = { ...script, id: script.id || newIntegrity() };
        if (await save({ [scope]: next })) choose(scope);
    }

    async function importFiles(input: HTMLInputElement) {
        const files = Array.from(input.files ?? []);
        input.value = '';
        if (!files.length) return;
        busy = true;
        try {
            const added = await importScripts(files);
            busy = false;
            if (await save({ [scope]: [...list, ...added] })) query = '';
        } catch {
            error = 'Choose a JSON file with a regex script or a list of scripts. Nothing was imported.';
        } finally {
            busy = false;
        }
    }

    function download(items: RegexScript[]) {
        const single = items.length === 1;
        const data = JSON.stringify(single ? originalScript(items[0]) : items.map(originalScript), null, 4);
        downloadFile(
            'regex-' + (single ? items[0].scriptName : scope) + '.json',
            new Blob([data], { type: 'application/json' }),
        );
    }

    async function reorder(indices: number[], direction: number) {
        const next = list.slice();
        const moving = [...indices].sort((a, b) => direction * (b - a));
        let changed = false;
        // Walk from the leading edge, keeping adjacent selections together.
        for (const [i, index] of moving.entries()) {
            const to = index + direction;
            if (to < 0 || to >= list.length || moving[i - 1] === to) continue;
            [next[to], next[index]] = [next[index], next[to]];
            moving[i] = to;
            changed = true;
        }
        if (changed && (await save({ [scope]: next })) && bulk) selected = moving;
    }

    async function check(input: HTMLInputElement, saving: Promise<boolean>) {
        if (!(await saving)) input.checked = !input.checked;
    }

    function toggle(indices: number[], disabled: boolean) {
        return save({ [scope]: list.map((script, i) => (indices.includes(i) ? { ...script, disabled } : script)) });
    }

    function remove(indices: number[]) {
        if (
            confirm(
                indices.length === 1
                    ? 'Delete “' + list[indices[0]].scriptName + '”?'
                    : 'Delete ' + indices.length + ' scripts?',
            )
        )
            void save({ [scope]: list.filter((_, i) => !indices.includes(i)) });
    }

    const marked = $derived(list.filter((_, i) => selected.includes(i)));
    async function move(to: Scope) {
        if (
            !lists ||
            !confirm(
                'Move ' +
                    marked.length +
                    ' to ' +
                    locations[to] +
                    '? This also removes the originals from ' +
                    locations[scope] +
                    '.',
            )
        )
            return;
        const destination = lists[to];
        const moved = marked.map((item) =>
            !item.id || destination.some((dest) => dest.id === item.id) ? { ...item, id: newIntegrity() } : item,
        );
        if (
            await save({
                moveFrom: scope,
                [scope]: list.filter((_, i) => !selected.includes(i)),
                [to]: [...destination, ...moved],
            })
        )
            choose(to);
    }
</script>

<svelte:window
    onbeforeunload={(e) => {
        if (form?.dirty()) e.preventDefault();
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
            bind:ref={container}
            class="fixed top-1/2 left-1/2 z-30 flex max-h-[92dvh] w-[min(34rem,94vw)] -translate-1/2 flex-col gap-3 overflow-y-auto rounded-[15px] border border-edge bg-glass p-4 text-sm shadow-xl backdrop-blur-md sm:p-5"
        >
            <div class="flex items-center justify-between gap-2">
                <Dialog.Title class="grow text-base font-semibold">
                    {editing ? (editing.index < 0 ? 'New regex script' : 'Edit regex script') : 'Regex scripts'}
                </Dialog.Title>
                {#if !editing && lists}
                    <label class="flex min-h-10 items-center gap-2 text-soft">
                        <input
                            type="checkbox"
                            class="size-4 accent-accent"
                            disabled={stale || busy}
                            checked={enabled}
                            onchange={(e) => check(e.currentTarget, save({ enabled: !enabled }))}
                        />
                        Enable regex
                    </label>
                {/if}
                <button class="drawer-action -mr-2" aria-label="Close regex" onclick={dismiss} disabled={busy}>
                    <X size={18} />
                </button>
            </div>
            <Dialog.Description class="-mt-2 text-[13px] text-soft">
                {#if editing}
                    {locations[scope]}{scope === 'global' ? '' : ' · ' + source}
                {:else}
                    Scripts run in order, starting with global scripts, then the writing preset and finally the
                    character.
                {/if}
            </Dialog.Description>
            {#if stale}
                <p role="alert" class="text-accent">
                    Settings or the current chat changed.
                    {connection.stale ? 'Reload before editing.' : 'Reopen Regex to refresh.'}
                </p>
            {:else if error}
                <p role="alert" class="text-accent">{error}</p>
            {/if}
            {#if lists && solo}
                {#if editing}
                    <RegexForm
                        bind:this={form}
                        source={editing.source}
                        {solo}
                        {chat}
                        busy={busy || stale}
                        save={store}
                        cancel={() => {
                            editing = undefined;
                            error = '';
                        }}
                    />
                {:else if !enabled}
                    <p>Enable regex to run and manage scripts.</p>
                {:else}
                    <fieldset disabled={busy || stale} class="grid min-w-0 gap-3">
                        <div class="flex gap-1 rounded-xl bg-ink/5 p-1">
                            {#each scopes as key (key)}
                                <button
                                    class="min-h-10 grow rounded-lg px-1 text-[13px] font-medium text-soft aria-pressed:bg-ink/10 aria-pressed:text-ink"
                                    aria-pressed={scope === key}
                                    onclick={() => choose(key)}
                                >
                                    {locations[key]}
                                </button>
                            {/each}
                        </div>
                        {#if scope === 'scoped' && !card}
                            <p class="p-3 text-center text-soft">Open a character chat to manage its scripts.</p>
                        {:else}
                            {#if scope !== 'global'}
                                <label
                                    class="flex min-w-0 items-center gap-2 rounded-lg border border-edge p-3 wrap-anywhere"
                                >
                                    <input
                                        type="checkbox"
                                        class="size-4 shrink-0 accent-accent"
                                        checked={allowed(scope)}
                                        onchange={(e) =>
                                            scope !== 'global' &&
                                            check(e.currentTarget, save({ allowed: { scope, value: !allowed(scope) } }))
                                        }
                                    />
                                    Allow scripts from {source}
                                </label>
                                {#if scope === 'preset' && !connection.library.openai.has(connection.presetName)}
                                    <p class="text-[13px] text-soft">
                                        This preset has no saved file. Scripts here live in the current settings until
                                        you save the writing preset.
                                    </p>
                                {/if}
                            {/if}
                            <div class="flex items-center gap-2">
                                <button class="primary" onclick={() => edit()}><Plus size={16} />New script</button>
                                <input
                                    class="hidden"
                                    type="file"
                                    accept=".json,application/json"
                                    multiple
                                    bind:this={file}
                                    onchange={(e) => importFiles(e.currentTarget)}
                                />
                                <button class="flex min-h-11 items-center gap-1.5 px-1" onclick={() => file?.click()}>
                                    <Upload size={15} />Import
                                </button>
                                {#if list.length}
                                    <button
                                        class="ml-auto min-h-11 px-2 text-accent"
                                        onclick={() => {
                                            bulk = !bulk;
                                            selected = [];
                                        }}
                                    >
                                        {bulk ? 'Done' : 'Select'}
                                    </button>
                                {/if}
                            </div>
                            {#if list.length > 4 || query}
                                <input
                                    type="search"
                                    oninput={() => (selected = [])}
                                    class="field mt-0"
                                    aria-label="Search scripts"
                                    placeholder="Search scripts"
                                    bind:value={query}
                                />
                            {/if}
                            {#if bulk}
                                <div class="flex flex-wrap items-center gap-x-3 rounded-xl bg-ink/5 px-3">
                                    <button
                                        class="min-h-11 text-accent"
                                        onclick={() =>
                                            (selected = selected.length
                                                ? []
                                                : results.filter((r) => !invalidScript(r.script)).map((r) => r.index))
                                        }
                                    >
                                        {selected.length ? 'Clear (' + selected.length + ')' : 'Select all'}
                                    </button>
                                    {#if selected.length}
                                        <button
                                            class="min-h-11 disabled:opacity-40"
                                            disabled={!!term}
                                            onclick={() => reorder(selected, -1)}
                                        >
                                            Move up
                                        </button>
                                        <button
                                            class="min-h-11 disabled:opacity-40"
                                            disabled={!!term}
                                            onclick={() => reorder(selected, 1)}
                                        >
                                            Move down
                                        </button>
                                        <button class="min-h-11" onclick={() => toggle(selected, false)}>Enable</button>
                                        <button class="min-h-11" onclick={() => toggle(selected, true)}>Disable</button>
                                        <button class="min-h-11" onclick={() => download(marked)}>Export</button>
                                        <button class="min-h-11" onclick={() => remove(selected)}>Delete</button>
                                        {#each scopes as to (to)}
                                            {#if to !== scope && (to !== 'scoped' || card)}
                                                <button class="min-h-11" onclick={() => move(to)}>
                                                    Move to {locations[to]}
                                                </button>
                                            {/if}
                                        {/each}
                                    {/if}
                                </div>
                            {/if}
                            {#key scope + term}
                                {#if results.length}
                                    <VList
                                        data={results}
                                        getKey={(item) => item.index}
                                        style="height:min(40dvh, 23rem, {results.length * 4.25}rem)"
                                        class="overscroll-contain"
                                    >
                                        {#snippet children(item)}
                                            {const index = $derived(item.index)}
                                            {const script = $derived(item.script)}
                                            <div
                                                class="flex min-h-[4.25rem] items-center gap-1 border-b border-edge px-1"
                                            >
                                                {#if invalidScript(script)}
                                                    <span class="min-w-0 grow truncate">
                                                        {script.scriptName}<span class="block text-xs text-accent">
                                                            Unreadable script
                                                        </span>
                                                    </span>
                                                    <button class="min-h-11 px-2" onclick={() => download([script])}>
                                                        Export
                                                    </button>
                                                    <button class="min-h-11 px-2" onclick={() => remove([index])}>
                                                        Delete
                                                    </button>
                                                {:else}
                                                    {#if bulk}
                                                        <input
                                                            class="size-5 shrink-0 accent-accent"
                                                            type="checkbox"
                                                            aria-label={'Select ' + script.scriptName}
                                                            value={index}
                                                            checked={selected.includes(index)}
                                                            onchange={(e) =>
                                                                (selected = e.currentTarget.checked
                                                                    ? [...selected, index]
                                                                    : selected.filter((i) => i !== index))
                                                            }
                                                        />
                                                    {:else}
                                                        <input
                                                            class="size-4 shrink-0 accent-accent"
                                                            type="checkbox"
                                                            aria-label={'Enable ' + script.scriptName}
                                                            checked={!script.disabled}
                                                            onchange={(e) =>
                                                                check(
                                                                    e.currentTarget,
                                                                    toggle([index], !script.disabled),
                                                                )
                                                            }
                                                        />
                                                    {/if}
                                                    <button
                                                        class="min-w-0 grow rounded-lg px-2 py-2 text-left hover:bg-ink/5"
                                                        aria-label={'Edit ' + script.scriptName}
                                                        onclick={() => edit(index)}
                                                    >
                                                        <span class="block truncate font-medium">
                                                            {script.scriptName}
                                                        </span>
                                                        <span class="block truncate font-mono text-xs text-soft">
                                                            {script.findRegex || 'No pattern'}
                                                        </span>
                                                    </button>
                                                    {#if !bulk}
                                                        {#if list.length > 1}
                                                            <button
                                                                class="drawer-action shrink-0 disabled:opacity-30"
                                                                disabled={!index || !!term}
                                                                aria-label={'Move up ' + script.scriptName}
                                                                onclick={() => reorder([index], -1)}
                                                            >
                                                                <ArrowUp size={16} />
                                                            </button>
                                                            <button
                                                                class="drawer-action shrink-0 disabled:opacity-30"
                                                                disabled={index === list.length - 1 || !!term}
                                                                aria-label={'Move down ' + script.scriptName}
                                                                onclick={() => reorder([index], 1)}
                                                            >
                                                                <ArrowDown size={16} />
                                                            </button>
                                                        {/if}
                                                        <DropdownMenu.Root>
                                                            <DropdownMenu.Trigger
                                                                class="drawer-action shrink-0"
                                                                aria-label={'Options for ' + script.scriptName}
                                                            >
                                                                <Ellipsis size={18} />
                                                            </DropdownMenu.Trigger>
                                                            <DropdownMenu.Portal>
                                                                <DropdownMenu.Content
                                                                    align="end"
                                                                    class="z-40 w-40 rounded-xl border border-edge bg-glass p-1.5 text-sm shadow-xl backdrop-blur-md"
                                                                >
                                                                    <DropdownMenu.Item
                                                                        class="chat-option cursor-pointer data-highlighted:bg-ink/8"
                                                                        onSelect={() => edit(-1, script)}
                                                                    >
                                                                        Duplicate
                                                                    </DropdownMenu.Item>
                                                                    <DropdownMenu.Item
                                                                        class="chat-option cursor-pointer data-highlighted:bg-ink/8"
                                                                        onSelect={() => download([script])}
                                                                    >
                                                                        Export
                                                                    </DropdownMenu.Item>
                                                                    <DropdownMenu.Item
                                                                        class="chat-option cursor-pointer data-highlighted:bg-ink/8"
                                                                        onSelect={() => remove([index])}
                                                                    >
                                                                        Delete
                                                                    </DropdownMenu.Item>
                                                                </DropdownMenu.Content>
                                                            </DropdownMenu.Portal>
                                                        </DropdownMenu.Root>
                                                    {/if}
                                                {/if}
                                            </div>
                                        {/snippet}
                                    </VList>
                                {:else}
                                    <p
                                        class="rounded-xl border border-dashed border-edge px-3 py-6 text-center text-soft"
                                    >
                                        {term ? 'No matching scripts.' : 'No scripts here yet.'}
                                    </p>
                                {/if}
                            {/key}
                        {/if}
                        <RegexPresets settings={base} {lists} character={!!card} {save} />
                        <RegexTest scripts={all} scopes={labels} {solo} chat={chat?.messages} file={chat?.file} />
                    </fieldset>
                {/if}
            {:else if !error}
                <p role="status">Loading scripts…</p>
            {/if}
        </Dialog.Content>
    </Dialog.Portal>
</Dialog.Root>
