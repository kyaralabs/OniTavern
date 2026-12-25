<script lang="ts">
    import ArrowDown from '@lucide/svelte/icons/arrow-down';
    import ArrowUp from '@lucide/svelte/icons/arrow-up';
    import ChevronDown from '@lucide/svelte/icons/chevron-down';
    import Ellipsis from '@lucide/svelte/icons/ellipsis';
    import Plus from '@lucide/svelte/icons/plus';
    import X from '@lucide/svelte/icons/x';
    import { Dialog, DropdownMenu } from 'bits-ui';
    import { onMount, tick, untrack } from 'svelte';
    import { VList } from 'virtua/svelte';
    import type { Settings } from '../../shared/contracts/settings.ts';
    import type { ChatSession } from './chat-session.svelte.ts';
    import type { Target } from './chat.ts';
    import type { Connection } from './connection.svelte.ts';
    import { downloadFile } from './download.ts';
    import { fields } from './fields.ts';
    import {
        addReply,
        chatConfig,
        deleteSet,
        newSet,
        parseSet,
        quickEnabled,
        quickExtension,
        quickSettings,
        saveSet,
        withQuickSettings,
        type QuickReplyConfig,
        type QuickReplyScope,
        type QuickReplySet,
        type QuickReplySettings,
    } from './quick-replies.ts';
    import QuickReplyForm from './QuickReplyForm.svelte';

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

    const original = untrack(() => target);
    const avatar = original?.avatar ?? '';
    let base = $state.raw(untrack(() => settings));
    let chat = $state.raw<ChatSession>();
    let error = $state('');
    let busy = $state(false);
    let name = $state('');
    let query = $state('');
    let file = $state<HTMLInputElement>();
    let form = $state<QuickReplyForm>();
    let container = $state<HTMLDivElement | null>(null);
    let editing = $state.raw<{ title: string; source: QuickReplySet; previous?: QuickReplySet; index?: number }>();
    const sets = $derived(connection.quickReplies);
    const selected = $derived(sets.find((set) => set.name === name) ?? sets[0]);
    const prefs = $derived(quickSettings(base));
    const enabled = $derived(quickEnabled(base));
    const stale = $derived(base !== settings || original !== target || connection.stale);
    const blocked = $derived(stale || busy || !!connection.pending || !!chat?.pending);
    const term = $derived(query.trim().toLowerCase());
    const rows = $derived(
        selected?.qrList
            .map((reply, index) => ({ reply, index }))
            .filter(({ reply }) => !term || (reply.label + ' ' + reply.message).toLowerCase().includes(term)) ?? [],
    );
    const scopes = $derived.by(() => {
        void chat?.pending;
        const items: { key: QuickReplyScope; label: string; links: QuickReplyConfig['setList'] }[] = [
            { key: 'global', label: 'All chats', links: prefs.config.setList },
        ];
        if (chat?.metadata && (avatar || original?.group))
            items.push({ key: 'chat', label: 'This chat', links: chatConfig(chat).setList });
        if (avatar)
            items.push({
                key: 'character',
                label: 'This character',
                links: prefs.characterConfigs[avatar]?.setList ?? [],
            });
        return items.map((scope) => ({
            ...scope,
            index: scope.links.findIndex((link) => link.set === selected?.name),
        }));
    });
    const assigned = $derived(scopes.filter((scope) => scope.index >= 0));

    onMount(() => {
        name = prefs.config.setList[0]?.set ?? '';
        void session?.then(
            (current) => (chat = current),
            () => (error = 'Could not load the current chat.'),
        );
    });

    function dismiss() {
        if (!busy && (!form?.dirty() || confirm('Discard changes to this Quick Reply?'))) close();
    }

    async function change(work: () => Promise<void>) {
        if (blocked) return false;
        error = '';
        busy = true;
        try {
            await work();
            return true;
        } catch (reason) {
            error = reason instanceof Error ? reason.message : 'Could not save your Quick Replies.';
            if (container) container.scrollTop = 0;
            return false;
        } finally {
            busy = false;
        }
    }

    async function preferences(next: QuickReplySettings, enableExtension = false) {
        const updated = withQuickSettings(base, next);
        if (enableExtension && !quickExtension(base)) {
            const extensions = fields(updated.extension_settings);
            const disabled = extensions.disabledExtensions;
            if (Array.isArray(disabled)) extensions.disabledExtensions = disabled.filter((id) => id !== 'quick-reply');
        }
        if (!(await connection.savePreferences(base, updated)))
            throw new Error('Could not save your settings. Reload before trying again.');
        base = connection.settings ?? base;
    }

    async function toggle(input: HTMLInputElement, key: 'isEnabled' | 'isCombined') {
        if (
            !(await change(() => preferences({ ...prefs, [key]: input.checked }, key === 'isEnabled' && input.checked)))
        )
            input.checked = !input.checked;
    }

    async function saveChat(config: QuickReplyConfig) {
        if (!chat || chat.saveError || !(await chat.saveMetadata({ quickReply: config })))
            throw new Error('Could not save changes to this chat. Check its save status before trying again.');
    }

    function assign(scope: QuickReplyScope, update: (links: QuickReplyConfig['setList']) => void) {
        return change(async () => {
            if (scope === 'chat') {
                const config = chatConfig(chat, true);
                update(config.setList);
                return saveChat(config);
            }
            const next = quickSettings(base);
            const config = scope === 'global' ? next.config : (next.characterConfigs[avatar] ??= { setList: [] });
            update(config.setList);
            if (scope === 'character' && !config.setList.length && Object.keys(config).length === 1)
                delete next.characterConfigs[avatar];
            await preferences(next);
        });
    }

    async function setMode(scope: QuickReplyScope, index: number, mode: string, select: HTMLSelectElement) {
        const saved = await assign(scope, (links) => {
            if (select.value === 'off') links.splice(index, 1);
            else {
                const isVisible = select.value === 'show';
                if (index < 0) links.push({ set: selected.name, isVisible });
                else links[index].isVisible = isVisible;
            }
        });
        if (!saved) select.value = mode;
    }

    // Save new files and links before removing the old file. A failed operation can leave a copy.
    async function unlink(previous: QuickReplySet, rename?: string) {
        function update(config: QuickReplyConfig) {
            if (!config.setList.some((link) => link.set === previous.name)) return false;
            if (rename) {
                for (const link of config.setList) if (link.set === previous.name) link.set = rename;
            } else config.setList = config.setList.filter((link) => link.set !== previous.name);
            return true;
        }
        const next = quickSettings(base);
        const here = chatConfig(chat, true);
        const changes = [next.config, ...Object.values(next.characterConfigs)].map(update);
        if (changes.includes(true)) await preferences(next);
        if (update(here)) await saveChat(here);
        await deleteSet(connection, previous);
    }

    function edit(entry: NonNullable<typeof editing>) {
        editing = entry;
        error = '';
        void tick().then(() => {
            if (container) container.scrollTop = 0;
        });
    }

    function editReply(index?: number) {
        const source = { ...selected, qrList: [...selected.qrList] };
        if (index === undefined) addReply(source);
        edit({
            title: index === undefined ? 'New reply' : 'Edit reply',
            previous: selected,
            source,
            index: index ?? source.qrList.length - 1,
        });
    }

    async function save(set: QuickReplySet) {
        const previous = editing?.previous;
        const rename = previous && previous.name !== set.name;
        if (
            rename &&
            !confirm(
                'Rename “' +
                    previous.name +
                    '”? Scripts, linked menus and other chat files will still use the old name.',
            )
        )
            return;
        if (
            await change(async () => {
                await saveSet(connection, set, rename ? undefined : previous);
                if (rename) await unlink(previous, set.name);
            })
        ) {
            name = set.name;
            query = '';
            editing = undefined;
        }
    }

    function reorder<T>(list: T[], index: number, direction: number) {
        const to = index + direction;
        [list[index], list[to]] = [list[to], list[index]];
    }

    async function updateReplies(index: number, direction?: number) {
        const set = editing?.previous ?? selected;
        const qrList = [...set.qrList];
        if (direction) reorder(qrList, index, direction);
        else if (confirm('Delete this reply from “' + set.name + '”?')) qrList.splice(index, 1);
        else return;
        if (await change(() => saveSet(connection, { ...set, qrList }, set))) editing = undefined;
    }

    async function importSet(input: HTMLInputElement) {
        const data = input.files?.[0];
        input.value = '';
        if (!data) return;
        await change(async () => {
            let set: QuickReplySet;
            try {
                set = parseSet(JSON.parse(await data.text()));
            } catch {
                throw new Error('Choose a JSON file with a Quick Reply set.');
            }
            const existing = sets.find((item) => item.name === set.name);
            if (existing && !confirm('Replace “' + set.name + '” and all its replies?')) return;
            await saveSet(connection, set, existing);
            name = set.name;
            query = '';
        });
    }

    function removeSet(set: QuickReplySet) {
        if (confirm('Delete “' + set.name + '” and all its replies?'))
            void change(async () => {
                await unlink(set);
                name = query = '';
            });
    }
</script>

<svelte:window
    onbeforeunload={(e) => {
        if (form?.dirty()) e.preventDefault();
    }}
/>

{#snippet arrows(label: string, index: number, total: number, move: (direction: number) => void)}
    {#if total > 1}
        <button
            class="drawer-action shrink-0 disabled:opacity-30"
            disabled={!index}
            aria-label={'Move up ' + label}
            onclick={() => move(-1)}
        >
            <ArrowUp size={16} />
        </button>
        <button
            class="drawer-action shrink-0 disabled:opacity-30"
            disabled={index === total - 1}
            aria-label={'Move down ' + label}
            onclick={() => move(1)}
        >
            <ArrowDown size={16} />
        </button>
    {/if}
{/snippet}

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
                <Dialog.Title class="grow text-base font-semibold">{editing?.title ?? 'Quick Replies'}</Dialog.Title>
                {#if !editing}
                    <label class="flex min-h-10 items-center gap-2 text-soft">
                        <input
                            type="checkbox"
                            class="size-4 accent-accent"
                            aria-label="Enable Quick Replies"
                            disabled={blocked}
                            checked={enabled}
                            onchange={(e) => toggle(e.currentTarget, 'isEnabled')}
                        />Enable
                    </label>
                {/if}
                <button class="drawer-action -mr-2" aria-label="Close Quick Replies" onclick={dismiss} disabled={busy}>
                    <X size={18} />
                </button>
            </div>
            <Dialog.Description class="-mt-2 text-[13px] wrap-anywhere text-soft">
                {#if editing}
                    {editing.index !== undefined
                        ? editing.source.name
                        : 'These options apply to every reply in this set.'}
                {:else if enabled}
                    Choose where each set runs. You can hide its buttons and keep automatic triggers.
                {:else}
                    Save messages and commands as buttons. Enable Quick Replies to show the bar and run triggers.
                {/if}
            </Dialog.Description>
            {#if stale}
                <p role="alert" class="text-accent">
                    Settings or the current chat changed.
                    {connection.stale ? 'Reload before editing.' : 'Reopen Quick Replies to refresh.'}
                </p>
            {:else if error}
                <p role="alert" class="text-accent">{error}</p>
            {/if}

            {#if editing}
                {const index = $derived(editing.index)}
                <QuickReplyForm
                    bind:this={form}
                    source={editing.source}
                    {index}
                    {sets}
                    busy={blocked}
                    cancel={() => {
                        editing = undefined;
                        error = '';
                    }}
                    {save}
                    remove={
                        index !== undefined && editing.previous?.qrList[index] ? () => updateReplies(index) : undefined
                    }
                />
            {:else}
                <fieldset class="grid min-w-0 gap-3" disabled={blocked}>
                    <div class="flex items-center gap-2">
                        {#if selected}
                            <select
                                class="field mt-0 min-w-0 grow"
                                aria-label="Reply set"
                                value={selected.name}
                                onchange={(e) => {
                                    name = e.currentTarget.value;
                                    query = error = '';
                                }}
                            >
                                {#each sets as set (set.name)}<option value={set.name}>{set.name}</option>{/each}
                            </select>
                        {/if}
                        <button
                            class="flex min-h-11 shrink-0 items-center gap-1 px-1 text-accent"
                            onclick={() => edit({ title: 'New set', source: newSet('') })}
                        >
                            <Plus size={16} />New set
                        </button>
                        <input
                            type="file"
                            class="hidden"
                            accept=".json,application/json"
                            bind:this={file}
                            onchange={(e) => importSet(e.currentTarget)}
                        />
                        <DropdownMenu.Root>
                            <DropdownMenu.Trigger class="drawer-action shrink-0" aria-label="Set actions">
                                <Ellipsis size={18} />
                            </DropdownMenu.Trigger>
                            <DropdownMenu.Portal>
                                <DropdownMenu.Content
                                    align="end"
                                    class="z-40 w-44 rounded-xl border border-edge bg-glass p-1.5 text-sm shadow-xl backdrop-blur-md"
                                >
                                    <DropdownMenu.Item
                                        class="chat-option cursor-pointer data-highlighted:bg-ink/8"
                                        onSelect={() => file?.click()}
                                    >
                                        Import set
                                    </DropdownMenu.Item>
                                    {#if selected}
                                        <DropdownMenu.Item
                                            class="chat-option cursor-pointer data-highlighted:bg-ink/8"
                                            onSelect={() =>
                                                downloadFile(
                                                    selected.name + '.json',
                                                    new Blob([JSON.stringify(selected, null, 4)], {
                                                        type: 'application/json',
                                                    }),
                                                )
                                            }
                                        >
                                            Export set
                                        </DropdownMenu.Item>
                                        <DropdownMenu.Item
                                            class="chat-option cursor-pointer data-highlighted:bg-ink/8"
                                            onSelect={() =>
                                                edit({
                                                    title: 'Duplicate set',
                                                    source: { ...selected, name: selected.name + ' copy' },
                                                })
                                            }
                                        >
                                            Duplicate set
                                        </DropdownMenu.Item>
                                        <DropdownMenu.Item
                                            class="chat-option cursor-pointer data-highlighted:bg-ink/8"
                                            onSelect={() => removeSet(selected)}
                                        >
                                            Delete set
                                        </DropdownMenu.Item>
                                    {/if}
                                </DropdownMenu.Content>
                            </DropdownMenu.Portal>
                        </DropdownMenu.Root>
                    </div>
                    {#if selected}
                        {#key selected.name}
                            <details class="group rounded-xl border border-edge px-3" open={!assigned.length}>
                                <summary
                                    class="flex min-h-11 cursor-pointer items-center justify-between gap-2 font-medium"
                                >
                                    {assigned.length
                                        ? assigned.map((scope) => scope.label).join(' · ')
                                        : 'Choose where to use this set'}
                                    <ChevronDown size={16} class="shrink-0 group-open:rotate-180" />
                                </summary>
                                {#each scopes as scope (scope.key)}
                                    {const mode = $derived(
                                        scope.index < 0 ? 'off' : scope.links[scope.index].isVisible ? 'show' : 'hide',
                                    )}
                                    <div class="flex flex-wrap items-center gap-1 border-t border-edge py-2">
                                        <label class="flex min-w-0 grow flex-wrap items-center gap-2">
                                            <span class="min-w-24 grow">{scope.label}</span>
                                            <select
                                                class="field mt-0 w-auto min-w-0 grow"
                                                aria-label={scope.label}
                                                value={mode}
                                                onchange={(e) => setMode(scope.key, scope.index, mode, e.currentTarget)}
                                            >
                                                <option value="off">Off</option>
                                                <option value="show">Buttons and triggers</option>
                                                <option value="hide">Triggers only</option>
                                            </select>
                                        </label>
                                        {#if scope.index >= 0}
                                            {@render arrows(scope.label, scope.index, scope.links.length, (direction) =>
                                                assign(scope.key, (links) => reorder(links, scope.index, direction)),
                                            )}
                                        {/if}
                                    </div>
                                {/each}
                                {#if scopes.length === 1}
                                    <p class="pb-2 text-[13px] text-soft">
                                        Open a chat to assign sets to that chat or character.
                                    </p>
                                {/if}
                                <label class="flex min-h-11 items-center gap-2 border-t border-edge">
                                    <input
                                        type="checkbox"
                                        class="size-4 accent-accent"
                                        checked={prefs.isCombined}
                                        onchange={(e) => toggle(e.currentTarget, 'isCombined')}
                                    />Combine sets without dividers
                                </label>
                            </details>
                        {/key}
                        <div class="flex items-center justify-between">
                            <button class="primary" onclick={() => editReply()}><Plus size={16} />New reply</button>
                            <button
                                class="min-h-11 px-2 text-accent"
                                onclick={() => edit({ title: 'Set options', source: selected, previous: selected })}
                            >
                                Set options
                            </button>
                        </div>
                        {#if selected.qrList.length > 5 || query}
                            <input
                                type="search"
                                class="field mt-0"
                                aria-label="Search replies"
                                placeholder="Search replies"
                                bind:value={query}
                            />
                        {/if}
                        {#key selected.name + term}
                            {#if rows.length}
                                <VList
                                    data={rows}
                                    getKey={(item) => item.index}
                                    style="height:min(40dvh, 23rem, {rows.length * 4.25}rem)"
                                    class="overscroll-contain"
                                >
                                    {#snippet children(item)}
                                        {const reply = $derived(item.reply)}
                                        <div class="flex min-h-[4.25rem] items-center gap-1 border-b border-edge px-1">
                                            <button
                                                class="min-w-0 grow rounded-lg px-2 py-2 text-left hover:bg-ink/5"
                                                aria-label={'Edit ' + (reply.label || reply.id)}
                                                onclick={() => editReply(item.index)}
                                            >
                                                <span class="block truncate font-medium">
                                                    {reply.label || reply.icon || 'Reply ' + reply.id}{reply.isHidden
                                                        ? ' · Hidden'
                                                        : ''}
                                                </span>
                                                <span class="block truncate text-xs text-soft">
                                                    {reply.message || 'No message'}
                                                </span>
                                            </button>
                                            {#if !term}
                                                {@render arrows(reply.label, item.index, rows.length, (direction) =>
                                                    updateReplies(item.index, direction),
                                                )}
                                            {/if}
                                        </div>
                                    {/snippet}
                                </VList>
                            {:else}
                                <p class="rounded-xl border border-dashed border-edge px-3 py-6 text-center text-soft">
                                    {term ? 'No matching replies.' : 'No replies in this set yet.'}
                                </p>
                            {/if}
                        {/key}
                    {:else}
                        <p class="py-4 text-center text-soft">Create a set to add your first reply.</p>
                    {/if}
                </fieldset>
            {/if}
        </Dialog.Content>
    </Dialog.Portal>
</Dialog.Root>
