<script lang="ts">
    import ArrowUp from '@lucide/svelte/icons/arrow-up';
    import BookOpen from '@lucide/svelte/icons/book-open';
    import ChevronDown from '@lucide/svelte/icons/chevron-down';
    import Copy from '@lucide/svelte/icons/copy';
    import Download from '@lucide/svelte/icons/download';
    import History from '@lucide/svelte/icons/history';
    import ImagePlus from '@lucide/svelte/icons/image-plus';
    import Plus from '@lucide/svelte/icons/plus';
    import Replace from '@lucide/svelte/icons/replace';
    import Trash2 from '@lucide/svelte/icons/trash-2';
    import UserRound from '@lucide/svelte/icons/user-round';
    import X from '@lucide/svelte/icons/x';
    import { Dialog } from 'bits-ui';
    import { tick, untrack } from 'svelte';
    import { toast } from 'svelte-sonner';
    import { estimateTokenCount } from 'tokenx';
    import { api } from './api.ts';
    import { cardDraft, embeddedBook, saveCard, validCardName } from './card-editor.ts';
    import type { Character } from './characters.ts';
    import { hasUnsavedChats, type ChatSession } from './chat-session.svelte.ts';
    import { portrait } from './chat.ts';
    import type { Connection } from './connection.svelte.ts';
    import { downloadFile } from './download.ts';
    import { fields, string } from './fields.ts';
    import { checkName, saveBook, updateBooks } from './lore-files.ts';
    import { extraBooks, withExtraBooks } from './lore-settings.ts';
    import { forgetCardScripts } from './regex-script.ts';
    import BookChoices from './BookChoices.svelte';
    import BookSelect from './BookSelect.svelte';
    import CardDefinitions from './CardDefinitions.svelte';

    let {
        card,
        session,
        connection,
        close,
        changed,
        restore,
        replace,
        convert,
    }: {
        card?: Character;
        session?: Promise<ChatSession>;
        connection: Connection;
        close: () => void;
        changed: (avatar: string, name?: string) => void;
        restore: (avatar: string) => void;
        replace: (card: Character) => void;
        convert: (card: Character) => void;
    } = $props();

    const base = untrack(() => cardDraft(card));
    let draft = $state(structuredClone(base));
    let image = $state<File>();
    let preview = $state('');
    let busy = $state(false);
    let error = $state('');
    let confirm = $state<'discard' | 'delete'>();
    let removeChats = $state(false);
    let lastGreeting = $state<HTMLTextAreaElement>();
    const cardDirty = $derived(!!image || JSON.stringify(draft) !== JSON.stringify(base));
    const name = $derived(draft.ch_name === base.ch_name ? base.ch_name : draft.ch_name.trim());
    const embedded = $derived(card?.data.character_book);
    const embeddedName = $derived(string(fields(embedded).name));
    const savedBooks = $derived(card && connection.settings ? extraBooks(connection.settings, card.avatar) : []);
    let selection = $state.raw<string[]>();
    const extras = $derived(selection ?? savedBooks);
    const booksDirty = $derived(JSON.stringify(extras) !== JSON.stringify(savedBooks));
    const dirty = $derived(cardDirty || booksDirty);
    const booksLocked = $derived(!connection.ready || connection.stale || !!connection.pending || !!connection.loading);
    // The card and additional links live in separate files. Retry only the second write if it failed.
    let savedAvatar = $state<string>();
    const tokens = $derived(
        estimateTokenCount(
            [
                draft.description,
                draft.first_mes,
                draft.personality,
                draft.scenario,
                draft.mes_example,
                draft.depth_prompt_prompt,
                draft.system_prompt,
                draft.post_history_instructions,
            ].join('\n'),
        ),
    );
    const area = 'field block h-auto min-h-23 resize-y py-2 text-base sm:h-auto sm:text-sm';

    $effect(() => {
        if (!image) return;
        const url = URL.createObjectURL(image);
        preview = url;
        return () => URL.revokeObjectURL(url);
    });

    function cancel() {
        if (busy) return;
        if (confirm) confirm = undefined;
        else if (dirty) confirm = 'discard';
        else close();
    }

    async function addGreeting() {
        draft.alternate_greetings.push('');
        await tick();
        lastGreeting?.focus();
    }

    function moveUp(index: number) {
        const list = draft.alternate_greetings;
        if (index) [list[index - 1], list[index]] = [list[index], list[index - 1]];
        else [draft.first_mes, list[0]] = [list[0], draft.first_mes];
    }

    async function importEmbedded() {
        if (busy || booksLocked || !card || !embedded) return;
        const title = prompt(
            'Import embedded book into Lorebooks as',
            embeddedName || base.world || card.name + '’s Lorebook',
        )?.trim();
        if (!title) return;
        busy = true;
        error = '';
        try {
            const book = embeddedBook(embedded);
            await updateBooks(undefined, async (names) => {
                checkName(names, title);
                await saveBook(title, book);
                connection.worldNames = [...names, title].sort((a, b) => a.localeCompare(b));
            });
            // Changing the primary link rewrites the embedded copy. Leave the card intact.
            if (title !== draft.world && !extras.includes(title)) selection = [...extras, title];
            toast.success(booksDirty ? 'Book imported. Save changes to link it.' : 'Book imported and linked.');
        } catch (reason) {
            error =
                reason instanceof Error && !reason.cause && !(reason instanceof TypeError)
                    ? reason.message
                    : 'Could not import the embedded book. Check Lorebooks before trying again.';
        } finally {
            busy = false;
        }
    }

    async function run(action: 'save' | 'delete' | 'duplicate' | 'png' | 'json') {
        if (busy) return;
        busy = true;
        error = '';
        try {
            if (action === 'save') {
                if (!name || name === '.' || (!card && !validCardName(name))) {
                    error = 'Enter a name that can be used as a filename, without .png.';
                    return;
                }
                if (booksDirty && booksLocked) {
                    error = connection.stale
                        ? 'Settings changed elsewhere. Reload before editing links.'
                        : 'Settings are busy. Try again.';
                    return;
                }
                if (!savedAvatar && image) {
                    const test = new Image();
                    test.src = preview;
                    try {
                        await test.decode();
                    } catch {
                        error = 'Could not read the portrait. Choose another picture.';
                        return;
                    }
                }
                const settings = connection.settings;
                if (!savedAvatar && (cardDirty || !card)) {
                    savedAvatar = await saveCard(card, base, { ...draft, ch_name: name }, image);
                    changed(savedAvatar, name);
                }
                const avatar = savedAvatar ?? card?.avatar;
                if (
                    booksDirty &&
                    (!settings ||
                        !avatar ||
                        !(await connection.savePreferences(settings, withExtraBooks(settings, avatar, extras))))
                ) {
                    error =
                        (savedAvatar ? 'Character saved. ' : '') +
                        'Could not save additional books. Your selection is still here. Try again.';
                    return;
                }
                toast.success(card ? 'Character saved' : 'Created ' + name);
            } else if (card && (action === 'png' || action === 'json')) {
                const file = await api('POST /api/characters/export', {
                    body: { avatar_url: card.avatar, format: action },
                });
                downloadFile(card.avatar.slice(0, -4) + '.' + action, file);
                return;
            } else if (card && action === 'duplicate') {
                const copy = await api('POST /api/characters/duplicate', { body: { avatar_url: card.avatar } });
                if ('error' in copy) throw new Error();
                changed(copy.path, card.name);
                toast.success('Created ' + copy.path);
            } else if (card && action === 'delete') {
                const active = await session?.catch(() => undefined);
                if (active?.hasDraft) {
                    error = 'Send or clear the draft before deleting this character.';
                    return;
                }
                if (hasUnsavedChats()) {
                    error = 'Finish saving chats before deleting a character.';
                    return;
                }
                await api('POST /api/characters/delete', {
                    body: {
                        avatar_url: card.avatar,
                        if_unchanged: String(card.date_added),
                        delete_chats: removeChats,
                    },
                });
                changed(card.avatar);
                toast.success('Deleted ' + card.name);
                const settings = connection.settings;
                if (settings) {
                    const next = forgetCardScripts(settings, card.avatar);
                    if (next !== settings && !(await connection.savePreferences(settings, next)))
                        toast.warning('Could not clear regex permissions for the deleted character.');
                }
            }
            close();
        } catch (cause) {
            const status = cause instanceof Error && cause.cause;
            if (action === 'png' || action === 'json') error = 'Could not download the card. Try again.';
            else if (status === 409) error = 'This card changed or was removed. Copy your edits before reopening it.';
            else if (status === 422) error = 'Could not load the selected lorebook. Choose another book or try again.';
            else if (action === 'save' && card) error = 'Could not save the character. Your edits are still here.';
            else error = 'Could not confirm the change. Check the character list before trying again.';
        } finally {
            busy = false;
        }
    }
</script>

<svelte:window
    onbeforeunload={(event) => {
        if (dirty || busy) event.preventDefault();
    }}
/>
<Dialog.Root
    open
    onOpenChange={(open) => {
        if (!open && !busy) close();
    }}
>
    <Dialog.Portal>
        <Dialog.Overlay class="fixed inset-0 z-30 bg-black/55" />
        <Dialog.Content
            class="fixed top-1/2 left-1/2 z-30 flex max-h-[94dvh] w-[min(40rem,96vw)] -translate-1/2 flex-col overflow-hidden rounded-2xl border border-edge bg-glass text-sm shadow-xl backdrop-blur-md"
            onInteractOutside={(event) => {
                if (busy || dirty || confirm) event.preventDefault();
            }}
            onEscapeKeydown={(event) => {
                event.preventDefault();
                cancel();
            }}
        >
            <div class="mx-4 flex min-h-14 shrink-0 items-center gap-2 border-b border-edge sm:mx-6">
                <Dialog.Title class="grow text-base font-semibold">
                    {card ? 'Edit character' : 'New character'}
                </Dialog.Title>
                <button class="drawer-action -mr-2" aria-label="Close editor" disabled={busy} onclick={cancel}>
                    <X size={19} />
                </button>
            </div>
            <Dialog.Description class="sr-only">Edit the card, greetings and linked lorebook.</Dialog.Description>
            <form
                class="flex min-h-0 flex-col"
                onsubmit={(event) => {
                    event.preventDefault();
                    if (!confirm && dirty) void run('save');
                }}
            >
                <div class="min-h-0 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6 sm:py-5">
                    <fieldset disabled={busy || !!confirm || !!savedAvatar} class="grid min-w-0 gap-4">
                        <div class="flex items-center gap-4">
                            <label
                                class="relative grid h-24 w-18 shrink-0 cursor-pointer place-items-center overflow-hidden rounded-xl border border-edge bg-ink/5 text-soft focus-within:outline-2 focus-within:outline-accent"
                            >
                                {#if image || card}
                                    <img
                                        src={image ? preview : portrait(card!.avatar)}
                                        alt=""
                                        class="absolute inset-0 size-full object-cover object-[center_30%]"
                                    />
                                {/if}
                                <span
                                    class={[
                                        'grid size-8 place-items-center rounded-full bg-glass/90 text-ink',
                                        (image || card) && 'absolute right-1 bottom-1',
                                    ]}
                                >
                                    <ImagePlus size={17} />
                                </span>
                                <input
                                    class="sr-only"
                                    type="file"
                                    accept="image/*"
                                    aria-label="Choose portrait"
                                    onchange={(event) => {
                                        image = event.currentTarget.files?.[0];
                                        event.currentTarget.value = '';
                                        error = '';
                                    }}
                                />
                            </label>
                            <div class="min-w-0 grow">
                                <label>
                                    Name<input
                                        class="field text-base"
                                        required
                                        bind:value={draft.ch_name}
                                        placeholder="Character name"
                                    />
                                </label>
                                {#if image}
                                    <button
                                        type="button"
                                        class="mt-1 text-[13px] text-accent"
                                        onclick={() => {
                                            image = undefined;
                                            error = '';
                                        }}
                                    >
                                        Undo picture change
                                    </button>
                                {:else if card}
                                    <p class="mt-1.5 truncate text-xs text-soft" title={card.avatar}>{card.avatar}</p>
                                {:else}
                                    <p class="mt-1.5 text-xs text-soft">Choose a portrait or use the default.</p>
                                {/if}
                            </div>
                        </div>
                        {#if card && name !== card.name}
                            <p class="text-[13px] text-soft">
                                The filename, linked chats and names on past messages stay the same.
                            </p>
                        {/if}
                        <label>
                            Description<textarea
                                data-markdown
                                class={area}
                                rows="4"
                                bind:value={draft.description}
                                placeholder="Who are they?"
                            ></textarea>
                        </label>
                        <label>
                            First message<textarea
                                data-markdown
                                class={area}
                                rows="4"
                                bind:value={draft.first_mes}
                                placeholder="How does the conversation start?"
                            ></textarea>
                        </label>
                        {#each draft.alternate_greetings as _, index (index)}
                            <div>
                                <div class="flex items-center gap-1">
                                    <label class="grow" for={'greeting-' + index}>Alternate greeting {index + 1}</label>
                                    <button
                                        type="button"
                                        class="drawer-action"
                                        aria-label={index ? 'Move greeting up' : 'Make first message'}
                                        title={index ? 'Move up' : 'Make first message'}
                                        onclick={() => moveUp(index)}
                                    >
                                        <ArrowUp size={16} />
                                    </button>
                                    <button
                                        type="button"
                                        class="drawer-action"
                                        aria-label={'Remove greeting ' + (index + 1)}
                                        onclick={() => draft.alternate_greetings.splice(index, 1)}
                                    >
                                        <Trash2 size={16} />
                                    </button>
                                </div>
                                <textarea
                                    data-markdown
                                    class={area}
                                    id={'greeting-' + index}
                                    rows="3"
                                    bind:this={lastGreeting}
                                    bind:value={draft.alternate_greetings[index]}
                                ></textarea>
                            </div>
                        {/each}
                        <button
                            class="-mt-3 flex min-h-11 items-center gap-2 justify-self-start text-accent"
                            type="button"
                            onclick={addGreeting}
                        >
                            <Plus size={16} />Add greeting
                        </button>
                        <details class="group rounded-xl border border-edge">
                            <summary class="flex min-h-11 cursor-pointer items-center gap-2 px-3 font-medium">
                                <BookOpen size={16} />Linked lore
                                <span class="min-w-0 flex-1 truncate text-right text-[13px] text-soft">
                                    {draft.world || (embedded ? 'Embedded' : '')}
                                </span><ChevronDown size={16} class="text-soft group-open:rotate-180" />
                            </summary>
                            <div class="grid gap-2 border-t border-edge p-3">
                                <BookSelect
                                    id="card-world"
                                    label="Primary lorebook"
                                    names={connection.worldNames}
                                    value={draft.world}
                                    change={(book) => (draft.world = book)}
                                    disabled={booksLocked}
                                />
                                {#if embedded}
                                    <p class="wrap-anywhere text-soft">
                                        Embedded in this card · {embeddedName || 'Unnamed book'}
                                    </p>
                                    <button
                                        type="button"
                                        class="min-h-11 justify-self-start text-accent"
                                        disabled={booksLocked}
                                        onclick={importEmbedded}
                                    >
                                        Import embedded book
                                    </button>

                                    {#if draft.world !== base.world}
                                        <p class="text-accent">
                                            {draft.world
                                                ? 'Saving replaces the embedded book.'
                                                : 'Saving removes the embedded book from this card.'}
                                        </p>
                                    {/if}
                                {/if}
                                <fieldset class="mt-1 min-w-0 border-t border-edge pt-2">
                                    <legend class="pr-2">Additional books</legend>
                                    <BookChoices
                                        names={connection.worldNames}
                                        selected={extras}
                                        change={(books) => (selection = books)}
                                        disabled={booksLocked}
                                    />
                                    <p class="mt-2 text-[13px] text-soft">
                                        Additional links stay in your settings when you export this card.
                                    </p>
                                </fieldset>
                            </div>
                        </details>
                        <CardDefinitions bind:draft />
                        {#if card}
                            <details class="group rounded-xl border border-edge">
                                <summary
                                    class="flex min-h-11 cursor-pointer items-center justify-between px-3 font-medium"
                                >
                                    File actions <ChevronDown size={16} class="text-soft group-open:rotate-180" />
                                </summary>
                                <div class="border-t border-edge px-1.5 py-1">
                                    {#if dirty}<p class="p-2 text-soft">Save or discard your changes first.</p>{/if}
                                    {#each ['png', 'json'] as const as format (format)}
                                        <button
                                            type="button"
                                            class="chat-option"
                                            disabled={dirty}
                                            onclick={() => run(format)}
                                        >
                                            <Download size={16} />Export {format.toUpperCase()}
                                        </button>
                                    {/each}
                                    <button
                                        type="button"
                                        class="chat-option"
                                        disabled={dirty}
                                        onclick={() => run('duplicate')}
                                    >
                                        <Copy size={16} />Duplicate card
                                    </button>
                                    <button
                                        type="button"
                                        class="chat-option"
                                        disabled={dirty}
                                        onclick={() => {
                                            convert(card!);
                                            close();
                                        }}
                                    >
                                        <UserRound size={16} />Create persona from card
                                    </button>
                                    <button
                                        type="button"
                                        class="chat-option"
                                        disabled={dirty}
                                        onclick={() => {
                                            replace(card!);
                                            close();
                                        }}
                                    >
                                        <Replace size={16} />Replace card…
                                    </button>
                                    <button
                                        type="button"
                                        class="chat-option"
                                        disabled={dirty}
                                        onclick={() => {
                                            restore(card!.avatar);
                                            close();
                                        }}
                                    >
                                        <History size={16} />Restore chat backup
                                    </button>
                                    <button
                                        type="button"
                                        class="chat-option text-red-300"
                                        disabled={dirty}
                                        onclick={() => {
                                            confirm = 'delete';
                                            error = '';
                                        }}
                                    >
                                        <Trash2 size={16} />Delete character
                                    </button>
                                </div>
                            </details>
                        {/if}
                    </fieldset>
                </div>
                <div class="max-h-[50dvh] shrink-0 overflow-y-auto border-t border-edge px-4 py-3 sm:px-6">
                    {#if error}<p role="alert" class="mb-2 text-accent">{error}</p>{/if}
                    {#if confirm === 'delete' && card}
                        <p class="wrap-anywhere">Delete {card.name} ({card.avatar})? This can’t be undone.</p>
                        <p class="mt-1 text-[13px] text-soft">
                            Kept chats will belong to any new card with this filename.
                        </p>
                        <label class="flex min-h-11 items-center gap-2">
                            <input type="checkbox" bind:checked={removeChats} disabled={busy} /> Also delete this
                            character’s chats
                        </label>
                        <div class="flex justify-end gap-4">
                            <button type="button" disabled={busy} onclick={cancel}>Cancel</button>
                            <button
                                type="button"
                                class="primary bg-red-300"
                                disabled={busy}
                                onclick={() => run('delete')}
                            >
                                Delete permanently
                            </button>
                        </div>
                    {:else if confirm === 'discard'}
                        <div class="flex flex-wrap items-center justify-end gap-4">
                            <span class="grow">
                                {savedAvatar ? 'Discard unsaved additional links?' : 'Discard changes?'}
                            </span>
                            <button type="button" onclick={cancel}>Keep editing</button>
                            <button type="button" class="primary" onclick={close}>Discard</button>
                        </div>
                    {:else}
                        <div class="flex items-center gap-3">
                            <div class="grow text-xs text-soft tabular-nums">≈ {tokens.toLocaleString()} tokens</div>
                            <button type="button" class="min-h-11 px-1" disabled={busy} onclick={cancel}>Cancel</button>
                            <button type="submit" class="primary shrink-0" disabled={busy || !dirty}>
                                {busy
                                    ? 'Working…'
                                    : savedAvatar
                                      ? 'Retry links'
                                      : card
                                        ? 'Save changes'
                                        : 'Create character'}
                            </button>
                        </div>
                    {/if}
                </div>
            </form>
        </Dialog.Content>
    </Dialog.Portal>
</Dialog.Root>
