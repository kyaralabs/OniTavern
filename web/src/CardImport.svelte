<script lang="ts">
    import Check from '@lucide/svelte/icons/check';
    import FileUp from '@lucide/svelte/icons/file-up';
    import Link from '@lucide/svelte/icons/link';
    import X from '@lucide/svelte/icons/x';
    import { Dialog } from 'bits-ui';
    import { untrack } from 'svelte';
    import { VList } from 'virtua/svelte';
    import type { Settings } from '../../shared/contracts/settings.ts';
    import { cardSource, formats, importCard } from './card-import.ts';
    import type { Character } from './characters.ts';
    import type { Connection } from './connection.svelte.ts';
    import { string } from './fields.ts';
    import { importTags } from './import-tags.ts';

    let {
        connection,
        replace,
        close,
    }: {
        connection: Connection;
        replace?: Character;
        close: (refresh: boolean) => void;
    } = $props();

    let files = $state.raw<File[]>([]);
    let links = $state(untrack(() => cardSource(replace)));
    let dragging = $state(false);
    const sources = $derived([
        ...files,
        ...links
            .split('\n')
            .map((value) => value.trim())
            .filter(Boolean),
    ]);
    const ready = $derived(connection.ready && !connection.stale && !connection.pending && !connection.loading);
    const allowed = $derived(ready && (replace ? sources.length === 1 : sources.length > 0));
    let progress = $state('');
    let controller = $state<AbortController>();
    let stopped = $state(false);
    let results = $state<{ name: string; error?: string }[]>([]);
    const saved = $derived(results.filter((item) => !item.error).length);
    let complete = $state(false);
    let warning = $state('');
    let embedded = $state(false);
    let tags = $state.raw<ReturnType<typeof importTags>>();
    let baseline: Settings;
    let selected = $state<string[]>([]);
    let saving = $state(false);
    let assigned = $state(false);
    const busy = $derived(!!controller || saving);

    function choose(list: FileList | null) {
        files = Array.from(list ?? []);
        if (replace && files.length) links = '';
    }

    async function addTags() {
        if (!tags || saving) return;
        saving = true;
        try {
            if (await connection.saveTags(baseline, tags.apply(selected))) {
                tags = undefined;
                assigned = true;
                warning = '';
            } else {
                warning = 'The cards are saved. Could not save their tags. Retry or assign tags later in Characters.';
            }
        } finally {
            saving = false;
        }
    }

    async function start() {
        if (!allowed || busy || !connection.settings) return;
        baseline = connection.settings;
        const queue = sources;
        const cards: Pick<Character, 'avatar' | 'tags'>[] = [];
        const signal = (controller = new AbortController()).signal;
        const username = string(baseline.username) || 'User';
        try {
            for (const [index, item] of queue.entries()) {
                if (signal.aborted) break;
                const name = typeof item === 'string' ? item : item.name;
                progress = 'Importing ' + (index + 1) + ' of ' + queue.length;
                try {
                    const { avatar, card } = await importCard(item, username, signal, replace);
                    results.push({ name: avatar });
                    if (card) {
                        cards.push({ avatar, tags: card.tags });
                        if (
                            card.data.character_book &&
                            !connection.worldNames.includes(string(card.data.extensions?.world))
                        )
                            embedded = true;
                    } else warning = 'A saved card could not be opened. Check it in Characters before importing again.';
                } catch (error) {
                    if (signal.aborted && error === signal.reason) break;
                    results.push({ name, error: error instanceof Error ? error.message : 'Import failed.' });
                }
            }
            stopped = results.length < queue.length;
            complete = true;
            if (cards.length) {
                tags = importTags(baseline, cards);
                if (tags) {
                    selected = [...tags.choices];
                    if (!tags.ask) await addTags();
                }
            }
        } catch {
            warning = 'The cards are saved. Manage their tags in Characters.';
        } finally {
            controller = undefined;
        }
    }

    function dismiss() {
        if (!busy) close(complete);
    }
</script>

<svelte:window
    onbeforeunload={(event) => {
        if (busy) event.preventDefault();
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
                if (busy || tags || sources.length) event.preventDefault();
            }}
            onEscapeKeydown={(event) => {
                if (busy) event.preventDefault();
            }}
        >
            <div class="mx-5 flex min-h-14 shrink-0 items-center gap-2 border-b border-edge">
                <Dialog.Title class="grow text-base font-semibold">
                    {replace ? 'Replace card' : 'Import characters'}
                </Dialog.Title>
                <button class="drawer-action -mr-2" aria-label="Close" disabled={busy} onclick={dismiss}>
                    <X size={19} />
                </button>
            </div>
            <div class="min-h-0 overflow-y-auto overscroll-contain px-5 py-5">
                <Dialog.Description class="sr-only">
                    Import character cards from files, links or IDs.
                </Dialog.Description>
                {#if controller}
                    <p role="status">{saving ? 'Saving tags…' : progress}</p>
                    <progress class="mt-4 w-full accent-accent" value={results.length} max={sources.length}></progress>
                {:else if complete}
                    <p role="status" class="font-medium">
                        {#if stopped}Import stopped.{/if}
                        {#if replace && saved}Card replaced{:else}{saved} of {sources.length} imported{/if}
                    </p>
                    {#if results.length}
                        <VList
                            data={results}
                            class="mt-2 max-h-40"
                            style={
                                'height:' + Math.min(results.length * (saved === results.length ? 48 : 100), 160) + 'px'
                            }
                        >
                            {#snippet children(result)}
                                <div class="flex min-h-12 items-center gap-2 py-1">
                                    {#if result.error}
                                        <X class="shrink-0 text-red-300" size={16} />
                                    {:else}
                                        <Check class="shrink-0 text-accent" size={16} />
                                    {/if}
                                    <div class="min-w-0">
                                        <p class="truncate" title={result.name}>{result.name}</p>
                                        {#if result.error}
                                            <p class="mt-0.5 text-[13px] text-soft">{result.error}</p>
                                        {/if}
                                    </div>
                                </div>
                            {/snippet}
                        </VList>
                    {/if}
                    {#if embedded}
                        <p class="mt-2 text-[13px] text-soft">
                            Embedded lore stays on the card. To use it in chat, open the character editor and choose
                            Linked lore → Import embedded book.
                        </p>
                    {/if}
                    {#if tags}
                        <fieldset class="mt-4 border-t border-edge pt-4" disabled={saving}>
                            <p class="font-medium">Add tags to your library?</p>
                            <p class="mt-1 text-[13px] text-soft">Each card keeps its own embedded tags either way.</p>
                            <div class="mt-2 flex flex-wrap gap-2">
                                {#each tags.choices as choice (choice)}
                                    <label
                                        class="flex min-h-10 max-w-full cursor-pointer items-center gap-2 rounded-xl border border-edge px-3 py-1.5 wrap-anywhere has-checked:bg-accent/10"
                                    >
                                        <input
                                            type="checkbox"
                                            class="accent-accent"
                                            value={choice}
                                            bind:group={selected}
                                        />
                                        {choice}
                                    </label>
                                {/each}
                            </div>
                        </fieldset>
                    {:else if assigned}
                        <p class="mt-3 text-soft">Tags added to your library.</p>
                    {/if}
                    {#if warning}<p role="alert" class="mt-3 text-accent">{warning}</p>{/if}
                {:else}
                    {#if replace}
                        <p class="mb-4 wrap-anywhere">
                            Replace <strong>{replace.name}</strong> ({replace.avatar}) with one file or link. Local
                            edits will be lost. Chats and group memberships stay linked.
                        </p>
                    {/if}
                    <label
                        class={[
                            'relative flex min-h-32 cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border border-dashed p-4 text-center hover:bg-ink/5 focus-within:outline-2 focus-within:outline-accent',
                            dragging ? 'border-accent bg-accent/10' : 'border-edge bg-ink/3',
                        ]}
                    >
                        <FileUp size={23} class="mb-1 text-accent" />
                        <span class="font-medium">{replace ? 'Choose a file' : 'Choose files or drop them here'}</span>
                        <span class="text-[13px] text-soft">PNG, JSON, YAML, CharX or BYAF</span>
                        <input
                            type="file"
                            aria-label="Card files"
                            class="absolute inset-0 size-full cursor-pointer opacity-0"
                            multiple={!replace}
                            accept={formats.map((ext) => '.' + ext).join(',')}
                            ondragover={(event) => {
                                event.preventDefault();
                                dragging = true;
                            }}
                            ondragleave={() => (dragging = false)}
                            ondrop={(event) => {
                                event.preventDefault();
                                dragging = false;
                                choose(event.dataTransfer?.files ?? null);
                            }}
                            onchange={(event) => {
                                choose(event.currentTarget.files);
                                event.currentTarget.value = '';
                            }}
                        />
                    </label>
                    {#if files.length}
                        <div class="mt-2 flex items-center gap-2">
                            <span class="min-w-0 grow truncate">
                                {files.length === 1 ? files[0].name : files.length + ' files selected'}
                            </span>
                            <button
                                class="drawer-action shrink-0"
                                aria-label="Remove files"
                                onclick={() => (files = [])}
                            >
                                <X size={16} />
                            </button>
                        </div>
                    {/if}
                    <label class="mt-5 block">
                        <span class="flex items-center gap-2 font-medium"><Link size={16} />Links or IDs</span>
                        <textarea
                            class="field block h-auto resize-y py-2 text-base sm:h-auto sm:text-sm"
                            rows={replace ? 2 : 3}
                            autocapitalize="off"
                            spellcheck="false"
                            bind:value={links}
                            oninput={(event) => {
                                if (replace && event.currentTarget.value.trim()) files = [];
                            }}
                            placeholder={replace ? 'Paste a link or ID' : 'One link or ID per line'}
                        ></textarea>
                    </label>
                    <p class="mt-2 text-[13px] text-soft">
                        Use a character site such as Chub or a direct PNG link allowed by your server.
                    </p>
                    {#if !ready}
                        <p class="mt-3 text-accent" role="status">
                            {connection.loading || connection.pending
                                ? 'Waiting for settings…'
                                : 'Reload settings in AI before importing.'}
                        </p>
                    {/if}
                    {#if replace && sources.length > 1}
                        <p class="mt-3 text-accent" role="alert">Choose just one card to replace this character.</p>
                    {/if}
                {/if}
            </div>
            <div class="flex shrink-0 items-center justify-end gap-4 border-t border-edge px-5 py-3">
                {#if controller}
                    <button
                        class="min-h-11"
                        disabled={stopped || saving}
                        onclick={() => {
                            controller?.abort();
                            stopped = true;
                        }}
                    >
                        {stopped ? 'Stopping…' : 'Stop'}
                    </button>
                {:else if tags}
                    <button class="min-h-11" disabled={saving} onclick={dismiss}>Skip</button>
                    <button class="primary" disabled={saving || !selected.length || !ready} onclick={addTags}>
                        {saving ? 'Saving…' : 'Add tags'}
                    </button>
                {:else if complete}
                    <button class="primary" onclick={dismiss}>Done</button>
                {:else}
                    <button class="min-h-11" onclick={dismiss}>Cancel</button>
                    <button class="primary" disabled={!allowed} onclick={start}>
                        {replace ? 'Replace card' : 'Import'}
                    </button>
                {/if}
            </div>
        </Dialog.Content>
    </Dialog.Portal>
</Dialog.Root>
