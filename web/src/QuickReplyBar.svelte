<script lang="ts">
    import ChevronDown from '@lucide/svelte/icons/chevron-down';
    import ChevronRight from '@lucide/svelte/icons/chevron-right';
    import ChevronLeft from '@lucide/svelte/icons/chevron-left';
    import { Popover } from 'bits-ui';
    import type { ChatSession } from './chat-session.svelte.ts';
    import type { Target } from './chat.ts';
    import type { Connection } from './connection.svelte.ts';
    import {
        activeSets,
        quickEnabled,
        quickSettings,
        type QuickReply,
        type QuickReplyAction,
    } from './quick-replies.ts';

    let {
        connection,
        chat,
        target,
        execute,
        disabled,
    }: {
        connection: Connection;
        chat: ChatSession;
        target: Target;
        execute: (action: QuickReplyAction) => void;
        disabled: boolean;
    } = $props();

    const combined = $derived(connection.settings && quickSettings(connection.settings).isCombined);
    const groups = $derived.by(() => {
        if (!connection.settings || !quickEnabled(connection.settings)) return [];
        // Chat metadata is plain data. Refresh its links after saves, including /qr-chat-set commands.
        void chat.pending;
        // The original bar moves a repeated set to its last visible position.
        return activeSets(connection, chat, target.avatar)
            .filter((link) => link.isVisible)
            .map((link) => link.set)
            .filter((set, i, visible) => visible.lastIndexOf(set) === i)
            .map((set) => ({ set, buttons: set.qrList.filter((reply) => !reply.isHidden) }))
            .filter((group) => group.buttons.length);
    });
    let path = $state.raw<QuickReplyAction[]>([]);
    const links = $derived.by(() => {
        const parent = path.at(-1);
        if (!parent) return [];
        return parent.reply.contextList.flatMap((link) => {
            const set = connection.quickReplies.find((item) => item.name === link.set);
            if (!set || path.slice(1).some((action) => action.set === set)) return [];
            // A self-link turns a visible reply into a menu for hidden, icon-bearing replies.
            const buttons = set.qrList.filter((reply) =>
                set === parent.set ? reply.isHidden && reply.icon : !reply.isHidden,
            );
            const prefix = link.isChained ? (parent.message ?? parent.reply.message) : '';
            return buttons.length ? [{ set, buttons, prefix }] : [];
        });
    });

    function run(action: QuickReplyAction) {
        const message = action.message?.replace(
            /%%parent(-\d+)?%%/g,
            (_, depth) => path.slice(Number(depth ?? -1))[0].reply.label,
        );
        execute({ ...action, message });
    }

    let loadedIcons: Promise<string[]> | undefined;
    function icons() {
        return (loadedIcons ??= import('./dialog-commands.ts').then(async ({ commandIcons }) =>
            (await commandIcons()).flat(),
        ));
    }
</script>

{#snippet label(reply: QuickReply)}
    {const text = $derived(reply.label || reply.title || reply.message || 'Reply')}
    {#if reply.icon}
        {#await icons()}
            <span class="truncate">{text}</span>
        {:then names}
            {#if names.includes(reply.icon)}
                <i class={['fa-solid', reply.icon]} aria-hidden="true"></i>
            {/if}
            {#if reply.showLabel || !names.includes(reply.icon)}
                <span class="truncate">{text}</span>
            {/if}
        {:catch}
            <span class="truncate">{text}</span>
        {/await}
    {:else}
        <span class="truncate">{text}</span>
    {/if}
{/snippet}

{#if groups.length}
    <div
        role="group"
        aria-label="Quick Replies"
        class="mb-1.5 flex min-w-0 items-center gap-1.5 overflow-x-auto overscroll-contain [scrollbar-width:thin]"
    >
        {#each groups as { set, buttons }, index (index)}
            {#if index && !combined}<span class="mx-1 h-5 w-px shrink-0 bg-edge"></span>{/if}
            {#each buttons as reply, i (i)}
                {const name = $derived(reply.label || reply.title || reply.message || 'Reply')}
                <div
                    class="flex shrink-0 items-stretch rounded-lg border border-edge bg-ink/5"
                    style:border-color={set.color && set.color !== 'transparent' ? set.color : undefined}
                    style:background-color={
                        set.color && !set.onlyBorderColor && set.color !== 'transparent' ? set.color : undefined
                    }
                >
                    <button
                        type="button"
                        class="flex min-h-9 max-w-48 items-center gap-1.5 rounded-lg px-3 font-medium hover:bg-ink/10 disabled:opacity-50 sm:min-h-8"
                        {disabled}
                        title={reply.title || reply.message}
                        aria-label={name}
                        onclick={() => execute({ set, reply })}
                    >
                        {@render label(reply)}
                    </button>
                    {#if
                        reply.contextList.some((link) => connection.quickReplies.some((item) => item.name === link.set))
                    }
                        <Popover.Root
                            onOpenChange={(open) => {
                                if (open) path = [{ set, reply }];
                            }}
                        >
                            <Popover.Trigger
                                {disabled}
                                class="grid w-8 place-items-center rounded-r-lg border-l border-edge hover:bg-ink/10"
                                aria-label={'More for ' + name}
                            >
                                <ChevronDown size={14} />
                            </Popover.Trigger>
                            <Popover.Portal>
                                <Popover.Content
                                    side="top"
                                    sideOffset={6}
                                    collisionPadding={8}
                                    aria-label={'Replies for ' + name}
                                    class="z-30 max-h-[50dvh] w-[min(17rem,90vw)] overflow-auto rounded-xl border border-edge bg-glass p-2 text-sm shadow-xl backdrop-blur-md"
                                >
                                    {#if path.length > 1}
                                        <button class="chat-option" onclick={() => (path = path.slice(0, -1))}>
                                            <ChevronLeft size={16} />Back
                                        </button>
                                    {/if}
                                    {#each links as menu, j (j)}
                                        <p class="truncate px-2 py-1 text-xs text-soft">{menu.set.name}</p>
                                        {#each menu.buttons as child, k (k)}
                                            {const message = $derived(
                                                (menu.prefix && child.message ? menu.prefix + ' | ' : '') +
                                                    child.message,
                                            )}
                                            {const action = $derived({ set: menu.set, reply: child, message })}
                                            <div class="flex items-center">
                                                <Popover.Close
                                                    class="chat-option min-w-0"
                                                    {disabled}
                                                    title={child.title || child.message}
                                                    aria-label={child.label || child.title || child.message}
                                                    onclick={() => run(action)}
                                                >
                                                    {@render label(child)}
                                                </Popover.Close>
                                                {#if
                                                    child.contextList.some(
                                                        (link) =>
                                                            link.set !== menu.set.name &&
                                                            !path
                                                                .slice(1)
                                                                .some((action) => action.set.name === link.set),
                                                    )
                                                }
                                                    <button
                                                        class="drawer-action shrink-0"
                                                        aria-label={'More for ' + child.label}
                                                        onclick={() => (path = [...path, action])}
                                                    >
                                                        <ChevronRight size={16} />
                                                    </button>
                                                {/if}
                                            </div>
                                        {/each}
                                    {:else}
                                        <p class="p-2 text-soft">No linked replies to show.</p>
                                    {/each}
                                </Popover.Content>
                            </Popover.Portal>
                        </Popover.Root>
                    {/if}
                </div>
            {/each}
        {/each}
    </div>
{/if}
