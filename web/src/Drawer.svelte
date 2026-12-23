<script lang="ts">
    import Pin from '@lucide/svelte/icons/pin';
    import PinOff from '@lucide/svelte/icons/pin-off';
    import X from '@lucide/svelte/icons/x';
    import { Popover } from 'bits-ui';
    import type { Snippet } from 'svelte';

    let {
        title,
        open,
        desktop,
        docked,
        busy,
        close,
        children,
    }: {
        title: string;
        open: boolean;
        desktop: boolean;
        docked: boolean;
        busy: boolean;
        close: () => void;
        children: Snippet;
    } = $props();

    let pinned = $state(true);
</script>

<Popover.Root
    {open}
    onOpenChange={(value) => {
        if (!value && !busy) close();
    }}
>
    {#if open && !docked}
        <div class="fixed inset-0 z-1 bg-black/45"></div>
    {/if}
    <Popover.ContentStatic
        class={['drawer', desktop && 'desktop-drawer']}
        aria-label={title}
        aria-modal={!desktop}
        trapFocus={!desktop}
        inert={busy}
        onInteractOutside={(event) => {
            if ((pinned && docked) || (event.target instanceof Element && event.target.closest('.sidebar')))
                event.preventDefault();
        }}
        onCloseAutoFocus={(event) => event.preventDefault()}
    >
        <div class="mx-3.5 flex h-14 shrink-0 items-center border-b border-edge">
            <h2 class="grow font-semibold tracking-tight">{title}</h2>
            {#if docked}
                <button
                    class="drawer-action"
                    aria-label={pinned ? 'Unpin' : 'Pin'}
                    title={pinned ? 'Unpin' : 'Pin'}
                    onclick={() => (pinned = !pinned)}
                >
                    {#if pinned}<PinOff size={17} />{:else}<Pin size={17} />{/if}
                </button>
            {/if}
            <button type="button" class="drawer-action -mr-2" aria-label="Close" onclick={close}>
                <X size={20} />
            </button>
        </div>
        {#key title}
            <div
                class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3.5 pt-2.5 pb-[calc(1rem+env(safe-area-inset-bottom))] sm:text-sm"
            >
                {@render children()}
            </div>
        {/key}
    </Popover.ContentStatic>
</Popover.Root>
