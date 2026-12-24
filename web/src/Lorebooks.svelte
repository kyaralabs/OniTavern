<script lang="ts">
    import ArrowLeft from '@lucide/svelte/icons/arrow-left';
    import Book from '@lucide/svelte/icons/book';
    import ChevronRight from '@lucide/svelte/icons/chevron-right';
    import Globe from '@lucide/svelte/icons/globe';
    import Download from '@lucide/svelte/icons/download';
    import Ellipsis from '@lucide/svelte/icons/ellipsis';
    import Plus from '@lucide/svelte/icons/plus';
    import RefreshCw from '@lucide/svelte/icons/refresh-cw';
    import Settings2 from '@lucide/svelte/icons/settings-2';
    import Upload from '@lucide/svelte/icons/upload';
    import { toast } from 'svelte-sonner';
    import { VList } from 'virtua/svelte';
    import type { Connection } from './connection.svelte.ts';
    import { downloadFile } from './download.ts';
    import { globalBooks } from './lore-settings.ts';
    import { checkName, importFile, loadBook, removeBook, saveBook, updateBooks, type OpenBook } from './lore-files.ts';
    import Lorebook from './Lorebook.svelte';
    import LoreSettings from './LoreSettings.svelte';

    let {
        connection,
        renameBook,
    }: { connection: Connection; renameBook: (source: OpenBook, name: string) => Promise<void> } = $props();
    let current = $state.raw<OpenBook>();
    let settings = $state<'global' | 'activation'>();
    let options = $state<ReturnType<typeof LoreSettings>>();
    let editor = $state<ReturnType<typeof Lorebook>>();
    let working = $state(false);
    let menu = $state(false);
    let query = $state('');
    let input = $state<HTMLInputElement>();
    const names = $derived(
        connection.worldNames.filter((name) => name.toLowerCase().includes(query.trim().toLowerCase())),
    );
    const active = $derived(connection.settings ? globalBooks(connection.settings) : []);

    export function dirty() {
        return working || options?.dirty() || editor?.dirty() || false;
    }

    export function canClose() {
        return !working && (options?.canClose() ?? editor?.canClose() ?? true);
    }

    function show(book?: OpenBook) {
        menu = false;
        current = book;
    }

    async function run(action: () => Promise<void>) {
        if (working) return;
        working = true;
        try {
            await action();
        } catch (reason) {
            toast.error(
                reason instanceof Error &&
                    !reason.cause &&
                    !(reason instanceof TypeError || reason instanceof SyntaxError)
                    ? reason.message
                    : 'Could not read or save this lorebook. Check the file and try again.',
            );
        } finally {
            working = false;
        }
    }

    function change(action?: (names: string[]) => Promise<void>) {
        return run(() =>
            updateBooks(current, async (names) => {
                await action?.(names);
                connection.worldNames = names.sort((a, b) => a.localeCompare(b));
            }),
        );
    }

    function create(action: 'new' | 'duplicate' | 'rename') {
        const rename = action === 'rename';
        const source = current;
        const name = prompt(
            rename ? 'Rename lorebook' : 'New lorebook name',
            source ? source.name + (rename ? '' : ' (1)') : '',
        )?.trim();
        if (!name || name === source?.name) return;
        void change(async (names) => {
            checkName(names, name);
            if (rename && source) {
                await renameBook(source, name);
                names.splice(names.indexOf(source.name), 1, name);
                show({ name, data: source.data });
                return;
            }
            const saved = await saveBook(name, source?.data ?? { entries: {} });
            names.push(name);
            show(saved);
        });
    }

    function remove(book: OpenBook) {
        if (!confirm('Delete “' + book.name + '” and all its entries? Any links to it will stop working.')) return;
        void change(async (names) => {
            await removeBook(book.name);
            names.splice(names.indexOf(book.name), 1);
            show();
        });
    }

    function upload() {
        if (!input) return;
        const file = input.files?.[0];
        input.value = '';
        if (!file) return;
        void change(async (names) => {
            const saved = await importFile(names, file);
            if (!saved) return;
            names.push(saved.name);
            show(saved);
        });
    }

    function download(book: OpenBook) {
        downloadFile(book.name + '.json', new Blob([JSON.stringify(book.data)], { type: 'application/json' }));
        menu = false;
    }
</script>

{#if !connection.ready}
    {#if connection.loading}
        <p role="status">Loading lorebooks…</p>
    {:else}
        <p role="alert">Could not load lorebooks.</p>
        <button class="chat-option text-accent" onclick={() => connection.load()}>Try again</button>
    {/if}
{:else if settings}
    <LoreSettings
        {connection}
        global={settings === 'global'}
        bind:this={options}
        close={() => (settings = undefined)}
    />
{:else if current}
    {const book = $derived(current)}
    {#key book.name}
        <Lorebook bind:this={editor} {connection} {book} {working} {change} {show}>
            <div class="flex items-center gap-1">
                <button
                    class="chat-option min-w-0 flex-1 gap-2 font-semibold"
                    aria-label="All lorebooks"
                    disabled={working}
                    onclick={() => show()}
                >
                    <ArrowLeft size={17} class="shrink-0 text-soft" /><span class="line-clamp-2">{book.name}</span>
                </button>
                <button
                    class="drawer-action shrink-0"
                    title="Book actions"
                    aria-label="Book actions"
                    aria-expanded={menu}
                    disabled={working}
                    onclick={() => (menu = !menu)}
                >
                    <Ellipsis size={19} />
                </button>
            </div>
            {#if menu}
                <fieldset disabled={working} class="grid grid-cols-2 rounded-xl border border-edge p-1 text-sm">
                    <button class="chat-option justify-center" onclick={() => create('rename')}>Rename</button>
                    <button class="chat-option justify-center" onclick={() => create('duplicate')}>Duplicate</button>
                    <button class="chat-option justify-center" onclick={() => download(book)}>
                        <Download size={15} />Export
                    </button>
                    <button class="chat-option justify-center text-accent" onclick={() => remove(book)}>
                        Delete book
                    </button>
                </fieldset>
            {/if}
        </Lorebook>
    {/key}
{:else}
    <div class="flex h-full flex-col gap-2">
        <div class="grid grid-cols-2 gap-2">
            <button class="primary" disabled={working} onclick={() => create('new')}><Plus size={17} />New book</button>
            <button
                class="chat-option justify-center border border-edge text-sm"
                disabled={working}
                onclick={() => input?.click()}
            >
                <Upload size={16} />Import
            </button>
            <input hidden type="file" accept=".json,.lorebook,.png" bind:this={input} onchange={upload} />
        </div>
        <div class="flex items-center gap-1">
            <input
                type="search"
                class="field mt-0 min-w-0"
                placeholder="Search lorebooks"
                aria-label="Search lorebooks"
                bind:value={query}
            />
            <button
                class="drawer-action shrink-0"
                aria-label="Refresh books"
                title="Refresh books"
                disabled={working}
                onclick={() => change()}
            >
                <RefreshCw size={16} />
            </button>
        </div>
        {#if names.length}
            {#key query}
                <VList data={names} getKey={(name) => name} class="min-h-24 flex-1 overscroll-contain">
                    {#snippet children(name)}
                        <button
                            class="chat-option min-h-13 border-b border-edge rounded-none"
                            disabled={working}
                            aria-label={'Open ' + name}
                            onclick={() => run(async () => show(await loadBook(name)))}
                        >
                            <Book size={17} class="shrink-0 text-soft" />
                            <span class="grow font-medium">{name}</span>
                            {#if active.includes(name)}
                                <span class="rounded-md bg-accent/10 px-2 py-1 text-xs text-accent">Global</span>
                            {/if}
                            <ChevronRight class="shrink-0 text-soft" size={16} />
                        </button>
                    {/snippet}
                </VList>
            {/key}
        {:else}
            <p class="grow p-2 text-sm text-soft" role="status">
                {query ? 'No matching books.' : 'Create a book of facts to include in your chats.'}
            </p>
        {/if}
        <button
            class="chat-option shrink-0 border-t border-edge rounded-none pt-3 text-soft"
            disabled={working}
            onclick={() => (settings = 'global')}
        >
            <Globe size={17} />Global books <span class="ml-auto text-sm">{active.length}</span>
        </button>
        <button class="chat-option shrink-0 text-soft" disabled={working} onclick={() => (settings = 'activation')}>
            <Settings2 size={17} />Advanced activation
        </button>
    </div>
{/if}
