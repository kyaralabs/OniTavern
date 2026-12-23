<script lang="ts">
    import ArrowDown from '@lucide/svelte/icons/arrow-down';
    import ArrowUp from '@lucide/svelte/icons/arrow-up';
    import Camera from '@lucide/svelte/icons/camera';
    import Check from '@lucide/svelte/icons/check';
    import ChevronDown from '@lucide/svelte/icons/chevron-down';
    import Plus from '@lucide/svelte/icons/plus';
    import Star from '@lucide/svelte/icons/star';
    import Volume2 from '@lucide/svelte/icons/volume-2';
    import VolumeX from '@lucide/svelte/icons/volume-x';
    import X from '@lucide/svelte/icons/x';
    import { untrack } from 'svelte';
    import { VList } from 'virtua/svelte';
    import { getCharacter, type Character } from './characters.ts';
    import { portrait } from './chat.ts';
    import {
        groupFields,
        groupName,
        groupPhoto,
        uploadPortrait,
        writeGroup,
        type Cards,
        type Group,
    } from './groups.ts';
    import Portrait from './Portrait.svelte';

    let {
        group,
        cards,
        names,
        busy = $bindable(),
        saved,
        remove,
        editCard,
        close,
        cancel,
    }: {
        group?: Group;
        cards: Cards;
        names: Map<string, string>;
        busy: boolean;
        saved: (group: Group) => void;
        remove: (group: Group) => Promise<void>;
        editCard: (card: Character) => void;
        close: () => void;
        cancel: () => void;
    } = $props();

    const initial = untrack(() => groupFields(group));
    let form = $state(structuredClone(initial));
    let photo = $state.raw<File>();
    let preview = $state('');
    let picking = $state(false);
    let query = $state('');
    let confirming = $state(false);
    let error = $state('');
    const dirty = $derived(!!photo || JSON.stringify(initial) !== JSON.stringify(form));
    const changedDelay = $derived(form.auto_mode_delay !== initial.auto_mode_delay);
    const suggested = $derived('Group: ' + form.members.map((avatar) => names.get(avatar) ?? avatar).join(', '));
    const candidates = $derived.by(() => {
        const term = query.trim().toLowerCase();
        return cards.filter(
            ({ name, avatar }) => name.toLowerCase().includes(term) || avatar.toLowerCase().includes(term),
        );
    });

    $effect(() => {
        if (!photo) return;
        const url = URL.createObjectURL(photo);
        preview = url;
        return () => URL.revokeObjectURL(url);
    });

    export function back() {
        if (!picking && !confirming) return false;
        picking = false;
        confirming = false;
        return true;
    }

    function confirmDelete(record: Group) {
        void run(() => remove(record));
    }

    function toggle(avatar: string) {
        if (form.members.includes(avatar)) {
            form.members = form.members.filter((member) => member !== avatar);
            form.disabled_members = form.disabled_members.filter((member) => member !== avatar);
        } else form.members.push(avatar);
    }

    function move(index: number, step: number) {
        const [member] = form.members.splice(index, 1);
        form.members.splice(index + step, 0, member);
    }

    async function run(action: () => Promise<void>) {
        if (busy) return;
        busy = true;
        error = '';
        try {
            await action();
        } catch (reason) {
            error = reason instanceof Error ? reason.message : 'Could not update this group.';
        } finally {
            busy = false;
        }
    }

    function submit(event: SubmitEvent) {
        event.preventDefault();
        if (confirming || !form.members.length) return;
        void run(async () => {
            if (photo) {
                form.avatar_url = await uploadPortrait(photo, group);
                photo = undefined;
            }
            const fields = $state.snapshot(form);
            if (!group || fields.name !== initial.name) fields.name = fields.name.trim() || suggested;
            saved(await writeGroup(group, fields));
        });
    }

    function openCard(avatar: string) {
        void run(async () => {
            const card = await getCharacter(avatar);
            close();
            editCard(card);
        });
    }
</script>

{#if picking}
    <div class="mx-5 my-3">
        <input
            type="search"
            class="field mt-0 text-base sm:text-sm"
            aria-label="Search characters"
            placeholder="Search characters"
            bind:value={query}
        />
    </div>
    {#if candidates.length}
        <VList
            data={candidates}
            getKey={(card) => card.avatar}
            class="min-h-16 shrink"
            style={'height:' + Math.min(candidates.length * 64, 352) + 'px'}
        >
            {#snippet children(card)}
                {const added = $derived(form.members.includes(card.avatar))}
                <button
                    class="flex w-full items-center gap-3 px-5 py-2 text-left hover:bg-ink/6 focus-visible:-outline-offset-2"
                    aria-label={(added ? 'Remove ' : 'Add ') + card.name}
                    aria-pressed={added}
                    onclick={() => toggle(card.avatar)}
                >
                    <Portrait
                        src={'/thumbnail?type=avatar&file=' + encodeURIComponent(card.avatar) + '&t=' + card.date_added}
                        name={card.name}
                        size="size-9"
                    />
                    <span class="min-w-0 grow">
                        <span class="block truncate font-medium">{card.name}</span>
                        <span class="block truncate text-xs text-soft">{card.avatar}</span>
                    </span>
                    {#if added}
                        <Check size={18} class="shrink-0 text-accent" />
                    {:else}
                        <Plus size={18} class="shrink-0 text-soft" />
                    {/if}
                </button>
            {/snippet}
        </VList>
    {:else}
        <p class="px-5 py-3 text-soft" role="status">
            {cards.length ? 'No matching characters.' : 'Create or import a character first.'}
        </p>
    {/if}
    <div class="mt-2 flex items-center justify-between border-t border-edge px-5 py-3">
        <span class="text-soft">{form.members.length} selected</span>
        <button class="primary" onclick={() => (picking = false)}>Done</button>
    </div>
{:else}
    <form class="flex min-h-0 flex-col" onsubmit={submit}>
        <div class="min-h-0 overflow-y-auto overscroll-contain px-5 py-4">
            <fieldset disabled={busy || confirming} class="grid min-w-0 gap-4">
                <div class="flex items-end gap-3">
                    <label
                        class="relative cursor-pointer rounded-lg focus-within:ring-2 focus-within:ring-accent"
                        title="Change group photo"
                    >
                        <Portrait
                            src={photo ? preview : groupPhoto(form.avatar_url)}
                            name="Group chat"
                            size="size-14"
                        />
                        <Camera size={19} class="absolute right-0 bottom-0 rounded-full bg-glass p-0.5" />
                        <input
                            type="file"
                            accept="image/*"
                            aria-label="Group photo"
                            class="absolute inset-0 size-full cursor-pointer opacity-0"
                            onchange={(event) => {
                                const file = event.currentTarget.files?.[0];
                                if (file) photo = file;
                                event.currentTarget.value = '';
                            }}
                        />
                    </label>
                    <label class="min-w-0 grow">
                        Group name
                        <input
                            class="field mt-1 text-base"
                            placeholder={form.members.length ? suggested : 'Optional'}
                            bind:value={form.name}
                        />
                    </label>
                    <button
                        type="button"
                        class="drawer-action shrink-0 aria-pressed:text-accent"
                        aria-label="Favourite group"
                        title="Favourite group"
                        aria-pressed={form.fav}
                        onclick={() => (form.fav = !form.fav)}
                    >
                        <Star size={18} fill={form.fav ? 'currentColor' : 'none'} />
                    </button>
                </div>
                {#if photo || groupPhoto(form.avatar_url)}
                    <button
                        type="button"
                        class="-mt-2 min-h-10 justify-self-start text-soft hover:text-ink"
                        onclick={() => {
                            photo = undefined;
                            form.avatar_url = '';
                        }}
                    >
                        Remove photo
                    </button>
                {/if}
                <div>
                    <div class="flex items-center justify-between gap-2">
                        <h3 class="font-medium">Members ({form.members.length})</h3>
                        <button
                            class="inline-flex min-h-11 items-center gap-1 text-accent"
                            type="button"
                            onclick={() => {
                                query = '';
                                picking = true;
                            }}
                        >
                            <Plus size={16} /> Add members
                        </button>
                    </div>
                    {#each form.members as avatar, index (index)}
                        {const name = $derived(names.get(avatar) ?? avatar)}
                        {const muted = $derived(form.disabled_members.includes(avatar))}
                        <div class="flex items-center border-t border-edge py-1">
                            <button
                                type="button"
                                class="flex min-h-11 min-w-0 flex-1 items-center gap-2 text-left enabled:hover:text-accent"
                                disabled={dirty || !names.has(avatar)}
                                title={dirty ? 'Save changes before editing the card' : avatar}
                                aria-label={'Edit card for ' + name}
                                onclick={() => openCard(avatar)}
                            >
                                <span class="hidden min-[390px]:block">
                                    <Portrait
                                        src={names.has(avatar) ? portrait(avatar) : undefined}
                                        {name}
                                        size="size-8"
                                    />
                                </span>
                                <span class={['min-w-0 truncate', muted && 'text-soft']}>
                                    {name}
                                    {#if !names.has(avatar)}
                                        <span class="block text-xs text-accent">Missing card</span>
                                    {/if}
                                </span>
                            </button>
                            <button
                                type="button"
                                class="drawer-action shrink-0 aria-pressed:text-accent"
                                aria-pressed={muted}
                                aria-label={(muted ? 'Unmute ' : 'Mute ') + name}
                                title={muted ? 'Unmute' : 'Mute'}
                                onclick={() =>
                                    (form.disabled_members = muted
                                        ? form.disabled_members.filter((member) => member !== avatar)
                                        : [...form.disabled_members, avatar])
                                }
                            >
                                {#if muted}<VolumeX size={17} />{:else}<Volume2 size={17} />{/if}
                            </button>
                            <button
                                type="button"
                                class="drawer-action shrink-0 disabled:opacity-30"
                                aria-label={'Move ' + name + ' up'}
                                title="Move up"
                                disabled={!index}
                                onclick={() => move(index, -1)}
                            >
                                <ArrowUp size={16} />
                            </button>
                            <button
                                type="button"
                                class="drawer-action shrink-0 disabled:opacity-30"
                                aria-label={'Move ' + name + ' down'}
                                title="Move down"
                                disabled={index === form.members.length - 1}
                                onclick={() => move(index, 1)}
                            >
                                <ArrowDown size={16} />
                            </button>
                            <button
                                type="button"
                                class="drawer-action shrink-0"
                                aria-label={'Remove ' + name}
                                title="Remove from group"
                                onclick={() => toggle(avatar)}
                            >
                                <X size={17} />
                            </button>
                        </div>
                    {:else}
                        <p class="text-soft">Choose at least one character.</p>
                    {/each}
                </div>
                <label>
                    Reply order
                    <select class="field text-base sm:text-sm" bind:value={form.activation_strategy}>
                        <option value={0}>Natural order</option>
                        <option value={1}>List order</option>
                        <option value={2}>Manual</option>
                        <option value={3}>Pooled order</option>
                    </select>
                </label>
                <details class="group rounded-xl border border-edge">
                    <summary class="flex min-h-12 cursor-pointer items-center justify-between px-3 font-medium">
                        Advanced <ChevronDown size={16} class="group-open:rotate-180" />
                    </summary>
                    <div class="grid gap-3 px-3 pb-3">
                        <label class="chat-option px-0">
                            <input
                                type="checkbox"
                                class="accent-accent"
                                bind:checked={form.allow_self_responses}
                            />Allow self replies
                        </label>
                        <label>
                            Character cards
                            <select class="field text-base sm:text-sm" bind:value={form.generation_mode}>
                                <option value={0}>Swap character cards</option>
                                <option value={1}>Join cards (exclude muted)</option>
                                <option value={2}>Join cards (include muted)</option>
                            </select>
                        </label>
                        {#if form.generation_mode}
                            <label>
                                Join prefix<textarea
                                    class="field min-h-16 py-2 text-base sm:text-sm"
                                    bind:value={form.generation_mode_join_prefix}
                                ></textarea>
                            </label>
                            <label>
                                Join suffix<textarea
                                    class="field min-h-16 py-2 text-base sm:text-sm"
                                    bind:value={form.generation_mode_join_suffix}
                                ></textarea>
                            </label>
                        {/if}
                        <div class="border-t border-edge pt-3">
                            <p class="mb-3 text-xs text-soft">Used by the current interface</p>
                            <label>
                                Auto mode delay (seconds)<input
                                    type="number"
                                    class="field text-base"
                                    min={changedDelay ? 1 : undefined}
                                    max={changedDelay ? 999 : undefined}
                                    step={changedDelay ? 1 : 'any'}
                                    required
                                    bind:value={form.auto_mode_delay}
                                />
                            </label>
                            <label class="chat-option px-0">
                                <input type="checkbox" class="accent-accent" bind:checked={form.hideMutedSprites} />Hide
                                muted characters’ expressions
                            </label>
                        </div>
                        {#if group}
                            <button type="button" class="chat-option text-red-300" onclick={() => (confirming = true)}>
                                Delete group
                            </button>
                        {/if}
                    </div>
                </details>
            </fieldset>
        </div>
        <div class="shrink-0 border-t border-edge px-5 py-3">
            {#if error}<p class="mb-3 wrap-anywhere text-accent" role="alert">{error}</p>{/if}
            {#if confirming && group}
                <p class="mb-3 wrap-anywhere">
                    Delete {groupName(group)} and all its chats? Character cards will stay. This cannot be undone.
                </p>
                <div class="flex items-center justify-end gap-4">
                    <button type="button" class="min-h-11" disabled={busy} onclick={() => (confirming = false)}>
                        Cancel
                    </button>
                    <button type="button" class="primary" disabled={busy} onclick={() => group && confirmDelete(group)}>
                        Delete group and chats
                    </button>
                </div>
            {:else}
                <div class="flex items-center justify-end gap-5">
                    <button type="button" class="min-h-11" disabled={busy} onclick={cancel}>Cancel</button>
                    <button type="submit" class="primary" disabled={busy || !form.members.length}>
                        {busy ? 'Please wait…' : group ? 'Save group' : 'Create group'}
                    </button>
                </div>
            {/if}
        </div>
    </form>
{/if}
