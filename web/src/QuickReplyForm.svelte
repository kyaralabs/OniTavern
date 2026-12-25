<script lang="ts">
    import ChevronDown from '@lucide/svelte/icons/chevron-down';
    import X from '@lucide/svelte/icons/x';
    import { untrack } from 'svelte';
    import type { QuickReplySet } from './quick-replies.ts';

    let {
        source,
        index,
        sets,
        busy,
        save,
        cancel,
        remove,
    }: {
        source: QuickReplySet;
        index?: number;
        sets: QuickReplySet[];
        busy: boolean;
        save: (set: QuickReplySet) => void;
        cancel: () => void;
        remove?: () => void;
    } = $props();

    const triggers = [
        ['executeOnStartup', 'When the app opens'],
        ['executeOnChatChange', 'When switching chats'],
        ['executeOnNewChat', 'When starting a new chat'],
        ['executeOnUser', 'After my message'],
        ['executeOnAi', 'After an AI reply'],
        ['executeBeforeGeneration', 'Before generation'],
        ['executeOnGroupMemberDraft', 'When a group speaker is chosen'],
    ] as const;
    const draft = $state(untrack(() => structuredClone(source)));
    const reply = $derived(index === undefined ? undefined : draft.qrList[index]);
    let picker = $state.raw<ReturnType<typeof loadIcons>>();

    async function loadIcons() {
        const { commandIcons } = await import('./dialog-commands.ts');
        return { icons: await commandIcons(), component: (await import('./CommandIcons.svelte')).default };
    }

    export function dirty() {
        return JSON.stringify(draft) !== JSON.stringify(source);
    }
</script>

<fieldset disabled={busy} class="grid min-w-0 gap-3">
    {#if reply}
        <label class="font-medium">
            Button label
            <input class="field" placeholder="Greeting" bind:value={reply.label} />
        </label>
        <label class="font-medium">
            Message or command
            <textarea
                class="field h-auto py-2 font-mono sm:h-auto"
                placeholder="Write a message or start with /"
                spellcheck="false"
                rows="4"
                bind:value={reply.message}
            ></textarea>
        </label>
        <details class="group rounded-xl border border-edge px-3">
            <summary class="flex min-h-11 cursor-pointer items-center justify-between font-medium">
                Automatic triggers<ChevronDown size={16} class="group-open:rotate-180" />
            </summary>
            <div class="grid gap-1 pb-3">
                {#each triggers as [key, label] (key)}
                    <label class="flex min-h-9 items-center gap-2">
                        <input type="checkbox" class="size-4 accent-accent" bind:checked={reply[key]} />{label}
                    </label>
                {/each}
                <label class="my-2">
                    Lorebook automation ID<input class="field" bind:value={reply.automationId} />
                </label>
                <label class="flex min-h-9 items-center gap-2">
                    <input
                        type="checkbox"
                        class="size-4 shrink-0 accent-accent"
                        bind:checked={reply.preventAutoExecute}
                    />Block other triggers while this runs
                </label>
            </div>
        </details>
        <details class="group rounded-xl border border-edge px-3">
            <summary class="flex min-h-11 cursor-pointer items-center justify-between font-medium">
                Button and icon<ChevronDown size={16} class="group-open:rotate-180" />
            </summary>
            <div class="grid gap-2 pb-3">
                <label class="flex min-h-9 items-center gap-2">
                    <input type="checkbox" class="size-4 accent-accent" bind:checked={reply.isHidden} />Hide from the
                    bar
                </label>
                <label>Tooltip<input class="field" placeholder="Use the message" bind:value={reply.title} /></label>
                <div class="flex items-end gap-2">
                    <label class="min-w-0 grow">
                        Icon<input class="field" placeholder="fa-star" bind:value={reply.icon} />
                    </label>
                    <button
                        class="min-h-11 px-2 text-accent"
                        onclick={() => (picker = picker ? undefined : loadIcons())}
                    >
                        {picker ? 'Close picker' : 'Choose icon'}
                    </button>
                </div>
                {#if picker}
                    {#await picker}
                        <p role="status">Loading icons…</p>
                    {:then ready}
                        <ready.component
                            icons={ready.icons}
                            choose={(value) => {
                                if (reply) reply.icon = value;
                                picker = undefined;
                            }}
                        />
                    {:catch}
                        <p role="alert">Could not load icons. Enter the Font Awesome name.</p>
                    {/await}
                {/if}
                <label class="flex min-h-9 items-center gap-2">
                    <input type="checkbox" class="size-4 accent-accent" bind:checked={reply.showLabel} />Show the label
                    with the icon
                </label>
            </div>
        </details>
        <details class="group rounded-xl border border-edge px-3">
            <summary class="flex min-h-11 cursor-pointer items-center justify-between font-medium">
                Linked menus<ChevronDown size={16} class="group-open:rotate-180" />
            </summary>
            <p class="pb-2 text-[13px] text-soft">
                Link a set to put its replies in a menu beside this button. Linking this set shows its hidden replies
                with icons.
            </p>
            {#each reply.contextList as link, i (i)}
                <div class="mb-1 border-t border-edge pt-2">
                    <div class="flex items-center gap-1">
                        <select aria-label={'Linked set ' + (i + 1)} class="field mt-0 min-w-0" bind:value={link.set}>
                            {#if !sets.some((item) => item.name === link.set)}
                                <option value={link.set}>{link.set || 'Missing set'}</option>
                            {/if}
                            {#each sets as set (set.name)}<option value={set.name}>{set.name}</option>{/each}
                        </select>
                        <button
                            class="drawer-action shrink-0"
                            aria-label={'Unlink ' + link.set}
                            onclick={() => reply?.contextList.splice(i, 1)}
                        >
                            <X size={16} />
                        </button>
                    </div>
                    <label class="flex min-h-10 items-center gap-2">
                        <input type="checkbox" class="size-4 accent-accent" bind:checked={link.isChained} />Run this
                        reply before the linked reply
                    </label>
                </div>
            {/each}
            <button
                class="min-h-11 text-accent"
                onclick={() => reply?.contextList.push({ set: draft.name, isChained: false })}
            >
                Link a set
            </button>
        </details>
    {:else}
        <label class="font-medium">
            Set name<input class="field" placeholder="My replies" bind:value={draft.name} />
        </label>
        <label class="flex min-h-10 items-center gap-2">
            <input type="checkbox" class="size-4 shrink-0 accent-accent" bind:checked={draft.disableSend} />Insert into
            the message box without sending
        </label>
        <label>
            When there’s a draft
            <select
                class="field"
                value={draft.injectInput ? (draft.placeBeforeInput ? 'before' : 'after') : 'replace'}
                onchange={(e) => {
                    const value = e.currentTarget.value;
                    draft.injectInput = value !== 'replace';
                    if (draft.injectInput) draft.placeBeforeInput = value === 'before';
                }}
            >
                <option value="replace">Replace the draft</option>
                <option value="before">Insert before the draft</option>
                <option value="after">Insert after the draft</option>
            </select>
        </label>
        <details class="group rounded-xl border border-edge px-3">
            <summary class="flex min-h-11 cursor-pointer items-center justify-between font-medium">
                Button color<ChevronDown size={16} class="group-open:rotate-180" />
            </summary>
            <div class="flex items-center gap-3">
                <span class="size-7 shrink-0 rounded-lg border border-edge" style:background-color={draft.color}></span>
                <input
                    class="field mt-0 min-w-0"
                    aria-label="Button color"
                    placeholder="transparent"
                    bind:value={draft.color}
                />
                <button class="min-h-11 shrink-0 text-accent" onclick={() => (draft.color = 'transparent')}>
                    Reset
                </button>
            </div>
            <label class="flex min-h-11 items-center gap-2">
                <input type="checkbox" class="size-4 accent-accent" bind:checked={draft.onlyBorderColor} />Apply color
                to the border only
            </label>
        </details>
    {/if}
    <div class="flex items-center justify-end gap-4">
        {#if remove}
            <button class="mr-auto min-h-11 text-accent" onclick={remove}>Delete reply</button>
        {/if}
        <button class="min-h-11" onclick={cancel}>Cancel</button>
        <button class="primary" disabled={!draft.name.trim()} onclick={() => save($state.snapshot(draft))}>
            {reply ? 'Save reply' : 'Save set'}
        </button>
    </div>
</fieldset>
