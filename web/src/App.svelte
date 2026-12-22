<script lang="ts">
    import ArrowRight from '@lucide/svelte/icons/arrow-right';
    import Info from '@lucide/svelte/icons/info';
    import Plug from '@lucide/svelte/icons/plug';
    import X from '@lucide/svelte/icons/x';
    import { Dialog } from 'bits-ui';
    import { getAbortSignal, onMount } from 'svelte';
    import { Toaster, toast } from 'svelte-sonner';
    import { api } from './api.ts';
    import { Connection } from './connection.svelte.ts';
    import ConnectionForm from './ConnectionForm.svelte';
    import Drawer from './Drawer.svelte';
    import mark from './oni.svg';

    const connection = new Connection();
    type Panel = '#about' | '#connections' | '';
    let panel = $state<Panel>('');

    function readLocation() {
        const { hash } = location;
        panel = hash === '#about' || hash === '#connections' ? hash : '';
        if (panel === '#connections' && !connection.ready) void connection.load();
        if (hash && !panel) {
            history.replaceState(null, '', location.pathname + location.search);
            toast.info('That page isn’t available in the preview yet.');
        }
    }

    function setPanel(next: Panel) {
        if (next) {
            if (panel) history.replaceState(history.state, '', next);
            else history.pushState({ fromHome: true }, '', next);
        } else if (history.state?.fromHome) {
            // A bookmarked sheet has no home entry to return to.
            history.back();
            return;
        } else {
            history.replaceState(null, '', location.pathname + location.search);
        }
        readLocation();
    }

    async function handoff(event: MouseEvent) {
        if (!connection.pending) return;
        event.preventDefault();
        if (await connection.pending) location.assign('/');
        else if (!panel) setPanel('#connections');
    }

    function beforeUnload(event: BeforeUnloadEvent) {
        if (connection.dirty || connection.pending) event.preventDefault();
    }

    onMount(readLocation);
</script>

<svelte:window
    onpopstate={readLocation}
    onstorage={() => connection.checkTab()}
    onpageshow={() => connection.checkTab()}
    onbeforeunload={beforeUnload}
/>

<div
    class="mx-auto flex min-h-[calc(100dvh-env(safe-area-inset-top)-env(safe-area-inset-bottom))] max-w-(--sheldWidth) flex-col bg-chat sm:border-x sm:border-edge"
>
    <header class="flex h-14 items-center justify-between border-b border-edge bg-glass px-3 sm:px-5">
        <div class="flex items-center gap-2">
            <img src={mark} alt="" width="32" height="32" />
            <span class="font-semibold tracking-tight">OniTavern</span>
            <span class="rounded-lg bg-accent/12 px-2 py-1 text-[13px] text-accent">Preview</span>
        </div>

        <nav class="flex items-center gap-1" aria-label="Preview">
            <Drawer
                title="API connections"
                open={panel === '#connections'}
                onOpenChange={(open) => setPanel(open ? '#connections' : '')}
            >
                {#snippet trigger()}
                    <Plug size={20} /> <span class="max-sm:sr-only">Connections</span>
                {/snippet}
                <ConnectionForm {connection} {handoff} />
            </Drawer>
            <Dialog.Root open={panel === '#about'} onOpenChange={(open) => setPanel(open ? '#about' : '')}>
                <Dialog.Trigger
                    class="flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-lg px-2 text-sm text-soft hover:bg-ink/8 hover:text-ink"
                >
                    <Info size={18} /> <span class="max-sm:sr-only">About</span>
                </Dialog.Trigger>
                <Dialog.Portal>
                    <Dialog.Overlay class="fixed inset-0 bg-black/60" />
                    <Dialog.Content
                        class="fixed inset-x-0 top-[calc(3.5rem+env(safe-area-inset-top))] bottom-0 flex flex-col rounded-t-[15px] border border-edge bg-glass backdrop-blur-md sm:inset-auto sm:top-1/2 sm:left-1/2 sm:max-h-[90dvh] sm:w-md sm:-translate-1/2 sm:rounded-[15px]"
                    >
                        <div class="flex h-14 shrink-0 items-center justify-between border-b border-edge pr-2 pl-4">
                            <Dialog.Title class="font-semibold">About this preview</Dialog.Title>
                            <Dialog.Close
                                aria-label="Close"
                                class="grid size-11 place-items-center rounded-lg text-soft hover:bg-ink/8 hover:text-ink"
                            >
                                <X size={20} />
                            </Dialog.Close>
                        </div>
                        <div class="overflow-auto p-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
                            <Dialog.Description>
                                This preview shares your settings with the current interface. Saving a Custom connection
                                changes it in both places. Chats and characters are still in the current version.
                            </Dialog.Description>
                            <p class="mt-4 text-soft">
                                To come back, bookmark this page or add it to your home screen from your browser’s menu.
                            </p>
                            <div
                                class="mt-5 flex flex-wrap items-baseline justify-between gap-2 border-t border-edge pt-4 text-sm"
                            >
                                <span class="text-soft">Server version</span>
                                <span aria-live="polite">
                                    {#await api('GET /version', { signal: getAbortSignal() })}
                                        Loading…
                                    {:then version}
                                        {version.pkgVersion}
                                        {#if version.gitRevision}
                                            <code class="ml-1 text-soft">{version.gitRevision}</code>
                                        {/if}
                                    {:catch}
                                        Unavailable
                                    {/await}
                                </span>
                            </div>
                        </div>
                    </Dialog.Content>
                </Dialog.Portal>
            </Dialog.Root>
        </nav>
    </header>

    <main class="flex flex-1 flex-col items-center justify-center px-4 pt-4 pb-14 text-center">
        <h1 class="text-xl font-semibold tracking-tight">Welcome to the tavern</h1>
        <p class="mt-3 max-w-sm text-balance text-soft">
            Set up a Custom connection here, then open the current interface to chat.
        </p>
        <button class="primary mt-6" onclick={() => setPanel('#connections')}>
            <Plug size={18} />
            {connection.dirty && !panel
                ? 'Resume editing'
                : connection.active
                  ? 'Edit connection'
                  : 'Set up connection'}
        </button>
        <a
            href="/"
            onclick={handoff}
            class="mt-2 inline-flex min-h-11 items-center justify-center gap-2 text-sm text-soft hover:text-ink"
        >
            Open current interface <ArrowRight size={19} />
        </a>
    </main>
</div>

<Toaster theme="dark" toastOptions={{ classes: { actionButton: 'min-h-11 min-w-11' } }} />
