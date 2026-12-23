<script lang="ts">
    import Pin from '@lucide/svelte/icons/pin';
    import PinOff from '@lucide/svelte/icons/pin-off';
    import X from '@lucide/svelte/icons/x';
    import { Dialog } from 'bits-ui';
    import type { Snippet } from 'svelte';
    import { MediaQuery } from 'svelte/reactivity';

    let {
        title,
        triggerLabel = title,
        open,
        onOpenChange,
        trigger,
        children,
        right = false,
    }: {
        title: string;
        triggerLabel?: string;
        open: boolean;
        onOpenChange: (open: boolean) => void;
        trigger: Snippet;
        children: Snippet;
        right?: boolean;
    } = $props();

    const wide = new MediaQuery('(min-width: 90rem)');
    let pinned = $state(false);
    const docked = $derived(open && wide.current && pinned);
</script>

{#snippet panel()}
    <div class="mx-4 flex h-14 shrink-0 items-center border-b border-edge">
        {#if docked}
            <h2 class="grow font-semibold tracking-tight">{title}</h2>
        {:else}
            <Dialog.Title class="grow font-semibold tracking-tight">{title}</Dialog.Title>
        {/if}
        {#if wide.current}
            <button
                type="button"
                class="drawer-action"
                aria-label={docked ? 'Unpin' : 'Pin'}
                onclick={() => (pinned = !pinned)}
            >
                {#if docked}<PinOff size={17} />{:else}<Pin size={17} />{/if}
            </button>
        {/if}
        <button type="button" class="drawer-action -mr-2" aria-label="Close" onclick={() => onOpenChange(false)}>
            <X size={20} />
        </button>
    </div>
    <div class="flex-1 overflow-y-auto overscroll-contain p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] sm:text-sm">
        {@render children()}
    </div>
{/snippet}

<Dialog.Root open={open && !docked} onOpenChange={(value) => onOpenChange(!docked && value)}>
    <Dialog.Trigger
        aria-label={triggerLabel}
        {title}
        class={[
            'flex h-11 min-w-11 items-center justify-center gap-2 rounded-lg px-2 text-sm',
            open ? 'bg-accent/12 text-accent' : 'text-soft hover:bg-ink/8 hover:text-ink',
        ]}
    >
        {@render trigger()}
    </Dialog.Trigger>
    {#if docked}
        <aside aria-label={title} class={['drawer', right && 'drawer-right']}>{@render panel()}</aside>
    {:else}
        <Dialog.Portal>
            <Dialog.Overlay
                class="fixed inset-x-0 top-[calc(3.5rem+env(safe-area-inset-top))] bottom-0 bg-black/50 backdrop-blur-sm sm:top-0 min-[90rem]:bg-transparent min-[90rem]:backdrop-blur-none"
            />
            <Dialog.Content class={['drawer', right && 'drawer-right']} aria-describedby={undefined}>
                {@render panel()}
            </Dialog.Content>
        </Dialog.Portal>
    {/if}
</Dialog.Root>
