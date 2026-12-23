<script lang="ts" module>
    import type { Character } from './characters.ts';
    import type { Descriptor } from './personas.ts';
    export type Editing = { id?: string; copy?: string; card?: Character };
    export type Changes = {
        name: string;
        profile: Descriptor;
        photo?: File;
        isDefault: boolean;
        linked: boolean;
        locked: boolean;
    };
</script>

<script lang="ts">
    import ChevronDown from '@lucide/svelte/icons/chevron-down';
    import Copy from '@lucide/svelte/icons/copy';
    import RefreshCw from '@lucide/svelte/icons/refresh-cw';
    import Trash2 from '@lucide/svelte/icons/trash-2';
    import { untrack } from 'svelte';
    import type { PersonaData } from '../../shared/contracts/settings.ts';
    import { connected, linkFor, matches } from './personas.ts';
    import { ownerName, portrait, type Target } from './chat.ts';
    import Portrait from './Portrait.svelte';

    let {
        editing,
        data,
        target,
        lock,
        books,
        current,
        multiple,
        busy,
        save,
        cancel,
        duplicate,
        remove,
        sync,
    }: {
        editing: Editing;
        data: PersonaData;
        target?: Target;
        lock?: string;
        books: string[];
        current: string;
        multiple: boolean;
        busy: boolean;
        save: (changes: Changes) => void;
        cancel: () => void;
        duplicate: (id: string) => void;
        remove: (id: string) => void;
        sync?: () => void;
    } = $props();

    const { id, copy, card } = untrack(() => editing);
    const source = id ?? copy ?? '';
    const original = untrack(() => data.persona_descriptions[source] ?? {});
    const link = untrack(() => linkFor(target));
    const wasLinked = !!id && !!link && connected(original, link);
    let linked = $state(wasLinked);
    let locked = $state(untrack(() => !!id && id === lock));
    let isDefault = $state(untrack(() => !!id && data.default_persona === id));
    let name = $state(untrack(() => card?.name ?? data.personas[source] ?? ''));
    let title = $state(original.title ?? '');
    let description = $state(card?.description ?? original.description ?? '');
    let lorebook = $state(original.lorebook ?? '');
    let position = $state(original.position ?? 0);
    let depth = $state(original.depth ?? 2);
    let role = $state(original.role ?? 0);
    let photo = $state.raw<File>();
    let preview = $state('');
    let confirm = $state<'delete' | 'sync'>();
    const replaces = $derived(
        link &&
            linked &&
            !wasLinked &&
            !multiple &&
            Object.values(data.persona_descriptions).some((item) => connected(item, link)),
    );
    const otherLinks = original.connections?.filter((item) => !link || !matches(item, link)) ?? [];
    let removed = $state<number[]>([]);
    const actions = 'flex min-h-12 cursor-pointer items-center justify-between gap-2 px-3 font-medium';
    $effect(() => {
        if (!photo) return;
        const url = URL.createObjectURL(photo);
        preview = url;
        return () => URL.revokeObjectURL(url);
    });

    function submit(event: SubmitEvent) {
        event.preventDefault();
        if (!name.trim() || busy || confirm) return;
        const profile: Descriptor = { ...original, title, description, lorebook, position, depth, role };
        if (copy) delete profile.connections;
        if (removed.length)
            profile.connections = original.connections?.filter((item) => !removed.includes(otherLinks.indexOf(item)));
        save({ name: name.trim(), profile, photo, isDefault, linked, locked });
    }
</script>

<form class="flex min-h-0 flex-col" onsubmit={submit}>
    <div class="min-h-0 overflow-y-auto overscroll-contain px-5 py-4">
        <fieldset class="grid min-w-0 gap-4" disabled={busy || !!confirm}>
            <div class="flex items-center gap-4">
                <label
                    class="relative flex w-20 shrink-0 cursor-pointer flex-col items-center gap-1 rounded-xl text-sm text-accent focus-within:outline-2"
                >
                    <Portrait
                        {name}
                        size="size-[68px]"
                        src={
                            preview ||
                            (card ? portrait(card.avatar) : source ? portrait(source, true) : '/img/user-default.png')
                        }
                    />
                    {photo ? 'Change' : 'Set photo'}
                    <input
                        type="file"
                        aria-label="Persona photo"
                        accept="image/*"
                        class="absolute inset-0 size-full cursor-pointer opacity-0"
                        onchange={(event) => {
                            const file = event.currentTarget.files?.[0];
                            if (file) photo = file;
                        }}
                    />
                </label>
                <div class="grid min-w-0 grow gap-2">
                    <label>Name<input class="field mt-1 text-base" required bind:value={name} /></label>
                    <label class="sr-only" for="persona-title">Title</label>
                    <input
                        id="persona-title"
                        class="field mt-0 text-base sm:text-sm"
                        placeholder="Title (optional)"
                        bind:value={title}
                    />
                </div>
            </div>
            <label>
                Description
                <textarea
                    class="field block h-auto min-h-28 resize-y py-2 text-base sm:h-auto sm:text-sm"
                    rows="4"
                    placeholder="How should the character see you?"
                    bind:value={description}
                ></textarea>
            </label>
            {#if card && /\{\{(?:char|user)\}\}/i.test(description)}
                <button
                    type="button"
                    class="text-left text-accent"
                    onclick={() =>
                        (description = description.replace(/\{\{(char|user)\}\}/gi, (_, key: string) =>
                            key.toLowerCase() === 'char' ? '{{user}}' : '{{char}}',
                        ))
                    }
                >
                    Swap user and character macros
                </button>
            {/if}
            <div class="divide-y divide-edge rounded-xl border border-edge">
                <details class="group">
                    <summary class={actions}>Use for <ChevronDown size={16} class="group-open:rotate-180" /></summary>
                    <div class="px-3 pb-4">
                        <label class="chat-option px-0">
                            <input type="checkbox" class="accent-accent" bind:checked={isDefault} />Default persona
                        </label>
                        {#if link && target}
                            <label class="chat-option px-0">
                                <input type="checkbox" class="accent-accent" bind:checked={linked} />Use with
                                {ownerName(target.avatar, target.group)}
                            </label>
                            {#if replaces}<p class="text-xs text-accent">This replaces the previous connection.</p>{/if}
                        {/if}
                        {#if lock !== undefined}
                            <label class="chat-option px-0">
                                <input type="checkbox" class="accent-accent" bind:checked={locked} />Lock to this chat
                            </label>
                            {#if locked && lock && lock !== id}
                                <p class="text-xs text-accent">
                                    This replaces the lock to {data.personas[lock] ?? lock}.
                                </p>
                            {/if}
                        {/if}
                        {#if !copy && otherLinks.length}
                            <p class="mt-1 text-xs text-soft">Other connections</p>
                            {#each otherLinks as item, i (i)}
                                <label class="chat-option px-0">
                                    <input
                                        type="checkbox"
                                        class="accent-accent"
                                        checked={!removed.includes(i)}
                                        onchange={(e) =>
                                            (removed = e.currentTarget.checked
                                                ? removed.filter((n) => n !== i)
                                                : [...removed, i])
                                        }
                                    />
                                    {item.type === 'group' ? 'Group ' + item.id : item.id}
                                </label>
                            {/each}
                        {/if}
                        <label class="mt-3 block">
                            Persona lorebook
                            <select
                                aria-label="Persona lorebook"
                                class="field block text-base sm:text-sm"
                                bind:value={lorebook}
                            >
                                <option value="">None</option>
                                {#if lorebook && !books.includes(lorebook)}
                                    <option value={lorebook}>{lorebook} (missing)</option>
                                {/if}
                                {#each books as book (book)}<option value={book}>{book}</option>{/each}
                            </select>
                        </label>
                    </div>
                </details>
                <details class="group">
                    <summary class={actions}>Advanced <ChevronDown size={16} class="group-open:rotate-180" /></summary>
                    <div class="grid gap-3 px-3 pb-4">
                        <label>
                            Include description
                            <select class="field text-base sm:text-sm" bind:value={position}>
                                <option value={0}>In Prompt Manager</option>
                                <option value={2}>Above Author’s Note</option>
                                <option value={3}>Below Author’s Note</option>
                                <option value={4}>At chat depth</option>
                                <option value={9}>Never</option>
                                {#if ![0, 2, 3, 4, 9].includes(position)}
                                    <option value={position}>Saved position {position}</option>
                                {/if}
                            </select>
                        </label>
                        {#if position === 4}
                            <div class="grid grid-cols-2 gap-3">
                                <label>
                                    Depth<input
                                        class="field text-base"
                                        type="number"
                                        min="0"
                                        max="9999"
                                        required
                                        bind:value={depth}
                                    />
                                </label>
                                <label>
                                    Role<select class="field text-base sm:text-sm" bind:value={role}>
                                        <option value={0}>System</option>
                                        <option value={1}>User</option>
                                        <option value={2}>Assistant</option>
                                    </select>
                                </label>
                            </div>
                        {/if}
                    </div>
                </details>
                {#if id}
                    <details class="group">
                        <summary class={actions}>
                            More actions <ChevronDown size={16} class="group-open:rotate-180" />
                        </summary>
                        <div class="border-t border-edge p-1.5">
                            <button type="button" class="chat-option" onclick={() => duplicate(id)}>
                                <Copy size={16} />Duplicate saved persona
                            </button>
                            {#if current === id && sync}
                                <button type="button" class="chat-option" onclick={() => (confirm = 'sync')}>
                                    <RefreshCw size={16} />Update earlier messages
                                </button>
                            {/if}
                            <button
                                type="button"
                                class="chat-option text-red-300"
                                disabled={!!data.personas[id] && Object.keys(data.personas).length < 2}
                                onclick={() => (confirm = 'delete')}
                            >
                                <Trash2 size={16} />Delete persona
                            </button>
                        </div>
                    </details>
                {/if}
            </div>
        </fieldset>
    </div>
    <div class="shrink-0 border-t border-edge px-5 py-3">
        {#if confirm && id}
            <p class="mb-3 wrap-anywhere">
                {confirm === 'delete'
                    ? 'Delete ' + data.personas[id] + ' and their picture? Past messages stay in your chats.'
                    : 'Give all your previous messages in this chat the saved name and picture of ' +
                      data.personas[id] +
                      '?'}
            </p>
            <div class="flex items-center justify-end gap-5">
                <button type="button" disabled={busy} onclick={() => (confirm = undefined)}>Cancel</button>
                <button
                    type="button"
                    class="primary"
                    disabled={busy}
                    onclick={() => (confirm === 'delete' ? remove(id) : sync?.())}
                >
                    {confirm === 'delete' ? 'Delete persona' : 'Update messages'}
                </button>
            </div>
        {:else}
            <div class="flex items-center justify-end gap-5">
                <button type="button" class="min-h-11" disabled={busy} onclick={cancel}>Cancel</button>
                <button type="submit" class="primary" disabled={busy || !name.trim()}>
                    {busy ? 'Saving…' : 'Save persona'}
                </button>
            </div>
        {/if}
    </div>
</form>
