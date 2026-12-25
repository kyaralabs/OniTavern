<script lang="ts">
    import { Dialog } from 'bits-ui';
    import { onMount, untrack } from 'svelte';
    import Lock from '@lucide/svelte/icons/lock';
    import LockOpen from '@lucide/svelte/icons/lock-open';
    import Upload from '@lucide/svelte/icons/upload';
    import SlidersHorizontal from '@lucide/svelte/icons/sliders-horizontal';
    import X from '@lucide/svelte/icons/x';
    import { toast } from 'svelte-sonner';
    import type { Settings } from '../../shared/contracts/settings.ts';
    import type { Reply } from '../../shared/contracts/responses.ts';
    import { api } from './api.ts';
    import type { ChatSession } from './chat-session.svelte.ts';
    import type { Connection } from './connection.svelte.ts';
    import type { Target } from './chat.ts';
    import { string, type Fields } from './fields.ts';
    import {
        backgroundSettings,
        backgroundImage,
        backgroundUrl,
        backgroundTitle,
        withBackground,
        chatBackgrounds,
        sortBackgrounds,
    } from './backgrounds.ts';
    import { askName, copyGlobal, uploadChat, uploadGlobal } from './background-files.ts';
    import BackgroundFolders from './BackgroundFolders.svelte';
    import BackgroundGrid from './BackgroundGrid.svelte';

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

    const opened = untrack(() => session);
    let chat = $state.raw<ChatSession>();
    let folders = $state.raw<Reply<'POST /api/backgrounds/folders'>>();
    let library = $state.raw<Reply<'POST /api/backgrounds/all'>['images']>([]);
    let dates = $state.raw<Reply<'POST /api/image-metadata/all'>['images']>();
    let active = $state('');
    let custom = $state(false);
    let manage = $state(false);
    let options = $state(false);
    let query = $state('');
    let selected = $state.raw<string[]>([]);
    let busy = $state(false);
    let choosing = $state(false);
    let error = $state('');
    let picker: HTMLInputElement;
    const bg = $derived(backgroundSettings(settings));
    const stale = $derived(opened !== session || connection.stale);
    let loadingChat = $state(untrack(() => !!(target?.avatar || target?.group)));
    const blocked = $derived(
        stale || busy || !!connection.pending || !!chat?.pending || !!chat?.saveError || connection.generating,
    );
    const locked = $derived.by(() => {
        void chat?.pending;
        return string(chat?.metadata?.custom_background);
    });
    const local = $derived.by(() => {
        void chat?.pending;
        return chatBackgrounds(chat?.metadata);
    });
    const current = $derived(locked || bg.url);
    const image = $derived(backgroundImage(current));
    const images = $derived(
        sortBackgrounds(
            library.map((item) => item.filename),
            bg.sortOrder,
            dates,
        ),
    );
    const animated = $derived(new Set(library.filter((item) => item.isAnimated).map((item) => item.filename)));
    const term = $derived(query.trim().toLowerCase());
    const folderImages = $derived(
        active ? images.filter((file) => folders?.imageFolderMap[file]?.includes(active)) : images,
    );
    const files = $derived(
        (custom ? sortBackgrounds([...new Set(local)], bg.sortOrder) : folderImages).filter((file) =>
            file.toLowerCase().includes(term),
        ),
    );
    const currentFile = $derived(
        locked
            ? (images.find((file) => backgroundUrl(file) === locked) ??
                  local.find((file) => backgroundUrl(file, true) === locked) ??
                  image ??
                  '')
            : bg.name,
    );
    const chosen = $derived(files.filter((file) => backgroundUrl(file, custom) === current || file === current));
    const tab =
        'min-h-11 rounded-lg px-2.5 text-soft aria-pressed:bg-ink/10 aria-pressed:text-ink disabled:opacity-50 sm:min-h-10 sm:px-3';
    const action = 'min-h-11 rounded-lg bg-ink/5 px-3 hover:bg-ink/10 sm:min-h-10';

    async function reload() {
        const [result, data] = await Promise.all([
            api('POST /api/backgrounds/all', {}),
            api('POST /api/backgrounds/folders', {}),
        ]);
        library = result.images;
        folders = data;
        if (!data.folders.some((folder) => folder.id === active)) active = '';
        dates = undefined;
        if (bg.sortOrder === 'newest' || bg.sortOrder === 'oldest')
            dates = (await api('POST /api/image-metadata/all', { body: { prefix: 'backgrounds/' } })).images;
    }

    onMount(() => {
        if (loadingChat) {
            void opened?.then(
                (value) => {
                    if (value.metadata) chat = value;
                    loadingChat = false;
                },
                () => {
                    error = 'Could not open this chat.';
                },
            );
        }
        void reload().catch(() => {
            error = 'Could not load backgrounds. Reopen this window to try again.';
        });
    });

    async function run(work: () => Promise<void>, refresh = true) {
        if (blocked) return;
        busy = true;
        error = '';
        try {
            await work();
        } catch (reason) {
            error = reason instanceof Error ? reason.message : 'Could not change the background.';
        } finally {
            if (refresh) {
                selected = [];
                await reload().catch(() => {
                    error ||= 'Could not refresh backgrounds. Reopen to check your changes.';
                });
            }
            busy = false;
        }
    }

    async function save(next: Settings) {
        if (!(await connection.savePreferences(settings, next)))
            throw new Error('Could not save your background. Check your settings and try again.');
    }

    function change(key: string, value: string | number | boolean) {
        return run(() => save({ ...settings, background: { ...bg, [key]: value } }), key === 'sortOrder');
    }

    async function updateChat(changes: Fields) {
        if (!chat || stale || !(await chat.saveMetadata(changes)))
            throw new Error('Could not save this background. Check the chat before trying again.');
    }

    function pick(file: string, shift: boolean) {
        if (manage) {
            selected = selected.includes(file)
                ? selected.filter((value) => value !== file)
                : custom
                  ? [file]
                  : [...selected, file];
            return;
        }
        void run(
            () =>
                custom || (locked && !shift)
                    ? updateChat({ custom_background: backgroundUrl(file, custom) })
                    : save(withBackground(settings, file)),
            false,
        );
    }

    function toggleMode(edit: boolean, localFiles: boolean) {
        manage = edit;
        if (custom !== localFiles) query = '';
        custom = localFiles;
        selected = [];
        error = '';
        if (custom) active = '';
    }

    async function choose() {
        if (!chat?.view) return;
        choosing = true;
        try {
            chat.runCommand(connection, chat.view.shell, { backgrounds: folderImages });
            await chat.pending;
            if (chat.error || chat.saveError) throw new Error(chat.error || chat.saveError);
        } finally {
            choosing = false;
        }
    }

    async function upload() {
        const files = Array.from(picker.files ?? []);
        picker.value = '';
        if (!files.length) return;
        for (const file of files) {
            if (!file.type.startsWith('image/') || !file.size) throw new Error('Choose a non-empty image file.');
            if (custom && chat) {
                const path = await uploadChat(file, chat.group || chat.name);
                await updateChat({ chat_backgrounds: [...chatBackgrounds(chat.metadata), path] });
            } else {
                const name = await uploadGlobal(file);
                if (active)
                    await api('POST /api/image-metadata/folders/assign', {
                        body: { id: active, paths: ['backgrounds/' + name] },
                    });
                await save(withBackground(settings, name));
            }
        }
        toggleMode(false, custom);
    }

    async function rename(file: string) {
        const name = askName(file, custom);
        if (!name) return;
        if (custom) {
            const copy = await copyGlobal(file, name);
            await save(withBackground(settings, copy));
            toast.success('Copied to global backgrounds.');
            return;
        }
        const move = (from: string, to: string) =>
            api('POST /api/backgrounds/rename', { body: { old_bg: from, new_bg: to } });
        await move(file, name);
        if (bg.name === file) {
            try {
                await save(withBackground(settings, name));
            } catch (reason) {
                // Keep the saved global choice usable if the settings writer refused it.
                await move(name, file).catch(() => {
                    throw new Error('Could not restore the old filename. Check both names before retrying.');
                });
                throw reason;
            }
        }
        if (locked === backgroundUrl(file)) await updateChat({ custom_background: backgroundUrl(name) });
    }

    async function remove(file: string, deleteImage = false) {
        if (
            !confirm(
                custom
                    ? deleteImage
                        ? 'Delete this image from the server? Other chats may still use it.'
                        : 'Remove this background from the chat and keep the image file?'
                    : 'Delete “' + file + '”? Other chats locked to this file will lose their background.',
            )
        )
            return;
        const unlock = locked === backgroundUrl(file, custom) || locked === file;
        if (custom) {
            if (deleteImage)
                await api('POST /api/images/delete', { body: { path: file } }).catch((reason) => {
                    // A retry can find the file gone after a lost reply.
                    if (reason instanceof Error && reason.cause === 404) return;
                    throw new Error('Could not delete the file. Select it to try again.', { cause: reason });
                });
            await updateChat({
                chat_backgrounds: local.filter((value) => value !== file),
                ...(unlock && { custom_background: undefined }),
            });
        } else {
            if (bg.name === file) {
                const fallback = images.find((value) => value !== file);
                if (!fallback) throw new Error('Upload a replacement before deleting the last background.');
                await save(withBackground(settings, fallback));
            }
            if (unlock) await updateChat({ custom_background: undefined });
            await api('POST /api/backgrounds/delete', { body: { bg: file } });
        }
    }
</script>

<Dialog.Root
    open
    onOpenChange={(open) => {
        if (!open && !busy) close();
    }}
>
    <Dialog.Portal>
        <Dialog.Overlay class="fixed inset-0 z-30 bg-black/55" />
        <Dialog.Content
            class="fixed top-1/2 left-1/2 z-30 max-h-[92dvh] w-[min(34rem,94vw)] -translate-1/2 overflow-y-auto rounded-[15px] border border-edge bg-glass p-4 text-sm shadow-xl backdrop-blur-md sm:p-5"
        >
            <div class="mb-3 flex items-center justify-between gap-2">
                <Dialog.Title class="grow text-base font-semibold">Background</Dialog.Title>
                {#if choosing}
                    <button class="primary" onclick={() => chat?.controller?.abort()}>Stop</button>
                {/if}
                <button
                    class="drawer-action aria-expanded:text-accent"
                    aria-label="Background options"
                    title="Background options"
                    aria-expanded={options}
                    onclick={() => (options = !options)}
                >
                    <SlidersHorizontal size={18} />
                </button>
                <button class="drawer-action -mr-2" aria-label="Close background" disabled={busy} onclick={close}>
                    <X size={18} />
                </button>
            </div>
            <Dialog.Description class="sr-only">
                Choose a global image or lock a background to the open chat.
            </Dialog.Description>
            {#if stale || chat?.saveError || error}
                <p role="alert" class="mb-3 text-accent wrap-anywhere">
                    {stale ? 'Settings or chat changed. Reopen to continue.' : chat?.saveError || error}
                </p>
            {:else if loadingChat}
                <p role="status" class="mb-3 text-soft">Loading chat background…</p>
            {/if}
            <fieldset disabled={blocked || !folders || loadingChat} class="min-w-0 space-y-3">
                <div class="flex items-center gap-3">
                    {#if image}
                        <img src={image} alt="" class="h-14 w-20 shrink-0 rounded-lg bg-ink/5 object-cover sm:w-24" />
                    {/if}
                    <div class="min-w-0 grow">
                        <p class="font-medium">{locked ? 'This chat only' : 'All chats'}</p>
                        <p class="truncate text-[13px] text-soft">
                            {backgroundTitle(currentFile)}
                        </p>
                    </div>
                    {#if chat}
                        <button
                            class={[action, 'flex items-center gap-1.5']}
                            onclick={() =>
                                run(() => updateChat({ custom_background: locked ? undefined : bg.url }), false)
                            }
                        >
                            {#if locked}<LockOpen size={15} />Unlock{:else}<Lock size={15} />Lock to chat{/if}
                        </button>
                    {/if}
                </div>
                {#if options}
                    <div class="space-y-2 border-y border-edge py-3">
                        {#key error}
                            <label class="flex items-center justify-between gap-2">
                                Fit
                                <select
                                    class="field mt-0 w-36 max-w-full"
                                    value={bg.fitting}
                                    onchange={(event) => change('fitting', event.currentTarget.value)}
                                >
                                    {#each ['classic', 'cover', 'contain', 'stretch', 'center'] as fit (fit)}
                                        <option value={fit}>{fit[0].toUpperCase() + fit.slice(1)}</option>
                                    {/each}
                                </select>
                            </label>
                            <label class="flex items-center justify-between gap-2">
                                Sort
                                <select
                                    class="field mt-0 w-36 max-w-full"
                                    value={bg.sortOrder}
                                    onchange={(event) => change('sortOrder', event.currentTarget.value)}
                                >
                                    <option value="az">A to Z</option>
                                    <option value="za">Z to A</option>
                                    <option value="newest">Newest first</option>
                                    <option value="oldest">Oldest first</option>
                                </select>
                            </label>
                            <label class="flex min-h-10 items-center justify-between gap-2">
                                Columns ({bg.thumbnailColumns})
                                <input
                                    aria-label="Thumbnail columns"
                                    type="range"
                                    min="2"
                                    max="8"
                                    value={bg.thumbnailColumns}
                                    class="h-8 w-32 accent-accent"
                                    onchange={(event) => change('thumbnailColumns', event.currentTarget.valueAsNumber)}
                                />
                            </label>
                            <label class="flex min-h-10 items-center justify-between gap-2">
                                Animate thumbnails
                                <input
                                    type="checkbox"
                                    class="size-4 accent-accent"
                                    checked={bg.animation}
                                    onchange={(event) => change('animation', event.currentTarget.checked)}
                                />
                            </label>
                        {/key}
                        {#if chat}
                            <button class={action} onclick={() => run(choose, false)}>
                                {choosing ? 'Choosing…' : 'Ask AI to choose'}
                            </button>
                        {:else}
                            <p class="text-soft">Open a chat to lock an image or ask AI to choose one.</p>
                        {/if}
                    </div>
                {/if}
                <div class="flex items-center gap-1">
                    <button class={tab} aria-pressed={!custom} onclick={() => toggleMode(false, false)}>Library</button>
                    <button class={tab} aria-pressed={custom} disabled={!chat} onclick={() => toggleMode(false, true)}>
                        This chat
                    </button>
                    <div class="grow"></div>
                    <button class={tab} aria-pressed={manage} onclick={() => toggleMode(!manage, custom)}>
                        {manage ? 'Done' : 'Manage'}
                    </button>
                </div>
                <div class="flex items-center gap-2">
                    <input
                        type="search"
                        aria-label="Find backgrounds"
                        placeholder="Find backgrounds"
                        class="field mt-0 min-w-0 flex-1"
                        bind:value={query}
                        oninput={() => (selected = [])}
                    />
                    <input
                        type="file"
                        accept="image/*"
                        aria-label="Background files"
                        hidden
                        multiple
                        bind:this={picker}
                        onchange={() => run(upload)}
                    />
                    <button class={[action, 'flex items-center gap-1.5']} onclick={() => picker.click()}>
                        <Upload size={15} />Upload
                    </button>
                </div>
                {#if !custom && folders}
                    <BackgroundFolders data={folders} {images} bind:active {manage} {selected} {run} />
                {/if}
                {#if manage}
                    {#if selected.length === 1}
                        <div class="flex flex-wrap gap-2">
                            <button class={action} onclick={() => run(() => rename(selected[0]))}>
                                {custom ? 'Copy to global' : 'Rename'}
                            </button>
                            {#if !custom && locked}
                                <button
                                    class={action}
                                    onclick={() => run(() => save(withBackground(settings, selected[0])))}
                                >
                                    Set for all chats
                                </button>
                            {/if}
                            <button class={action} onclick={() => run(() => remove(selected[0]))}>
                                {custom ? 'Remove from chat' : 'Delete'}
                            </button>
                            {#if custom}
                                <button
                                    class={[action, 'text-accent']}
                                    onclick={() => run(() => remove(selected[0], true))}
                                >
                                    Delete file
                                </button>
                            {/if}
                        </div>
                    {:else}
                        <p class="text-soft">
                            {selected.length
                                ? selected.length + ' selected'
                                : custom
                                  ? 'Select an image to copy or remove.'
                                  : 'Select images to organize, or one to rename or delete.'}
                        </p>
                    {/if}
                {:else if custom}
                    <p class="text-soft">Choosing an image here locks it to this chat.</p>
                {/if}
                {#if !folders && !error}
                    <p role="status">Loading backgrounds…</p>
                {:else if files.length}
                    {#key [custom, active, term, bg.thumbnailColumns, bg.sortOrder].join('|')}
                        <BackgroundGrid
                            {files}
                            {custom}
                            {animated}
                            animation={bg.animation}
                            columns={bg.thumbnailColumns}
                            {manage}
                            selected={manage ? selected : chosen}
                            {pick}
                        />
                    {/key}
                {:else}
                    <p class="rounded-xl border border-dashed border-edge px-3 py-6 text-center text-soft">
                        {term ? 'No matching backgrounds.' : 'No images here yet. Upload one to get started.'}
                    </p>
                {/if}
            </fieldset>
        </Dialog.Content>
    </Dialog.Portal>
</Dialog.Root>
