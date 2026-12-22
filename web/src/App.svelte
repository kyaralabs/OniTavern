<script lang="ts">
    import ArrowRight from '@lucide/svelte/icons/arrow-right';
    import Info from '@lucide/svelte/icons/info';
    import X from '@lucide/svelte/icons/x';
    import { Dialog } from 'bits-ui';
    import { onMount } from 'svelte';
    import { Toaster, toast } from 'svelte-sonner';
    import mark from './oni.svg';
    import tavern from './tavern.svg';

    let aboutOpen = $state(false);

    function readLocation() {
        aboutOpen = location.hash === '#about';
        if (location.hash && !aboutOpen) {
            history.replaceState(null, '', location.pathname + location.search);
            toast.info('That page isn’t available in the preview yet.');
        }
    }

    function setAbout(open: boolean) {
        if (open) {
            history.pushState({ fromHome: true }, '', '#about');
        } else if (history.state?.fromHome) {
            // Back closes the sheet. A bookmarked #about has no home entry to return to.
            history.back();
            return;
        } else {
            history.replaceState(null, '', location.pathname + location.search);
        }
        readLocation();
    }

    onMount(readLocation);
</script>

<svelte:window onpopstate={readLocation} />

<div class="flex min-h-[calc(100dvh-env(safe-area-inset-top)-env(safe-area-inset-bottom))] flex-col">
    <header class="flex items-center justify-between border-b border-white/10 px-5 py-3 sm:px-9 sm:py-4">
        <div class="flex items-center gap-2">
            <img src={mark} alt="" width="32" height="32" />
            <span class="text-xl font-semibold tracking-tight">OniTavern</span>
            <span class="ml-1 rounded-full bg-peach/10 px-2.5 py-1 text-xs font-medium text-peach">Preview</span>
        </div>

        <Dialog.Root open={aboutOpen} onOpenChange={setAbout}>
            <Dialog.Trigger
                class="flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-lg px-2 text-sm text-muted hover:bg-white/5 hover:text-paper"
            >
                <Info size={18} /> <span class="max-[23rem]:sr-only">About</span>
            </Dialog.Trigger>
            <Dialog.Portal>
                <Dialog.Overlay class="fixed inset-0 bg-black/60" />
                <Dialog.Content
                    class="fixed inset-x-0 bottom-0 max-h-[90dvh] overflow-auto rounded-t-3xl border border-white/10 bg-[#21212d] p-6 pb-[calc(1.5rem+env(safe-area-inset-bottom))] shadow-xl sm:inset-auto sm:top-1/2 sm:left-1/2 sm:w-md sm:-translate-1/2 sm:rounded-3xl sm:p-8"
                >
                    <div class="flex items-center justify-between gap-2">
                        <Dialog.Title class="font-display text-2xl">About this preview</Dialog.Title>
                        <Dialog.Close
                            aria-label="Close"
                            class="grid size-11 shrink-0 place-items-center rounded-full hover:bg-white/5"
                        >
                            <X size={20} />
                        </Dialog.Close>
                    </div>
                    <Dialog.Description class="mt-3 leading-relaxed text-muted">
                        This is an early look at the new OniTavern interface. Chats and characters are still in the
                        current version. Opening this preview leaves your files and settings unchanged.
                    </Dialog.Description>
                    <p class="mt-4 leading-relaxed text-muted">
                        To come back, bookmark this page or add it to your home screen from your browser’s menu.
                    </p>
                </Dialog.Content>
            </Dialog.Portal>
        </Dialog.Root>
    </header>

    <main class="flex flex-1 flex-col items-center justify-center px-5 pt-8 pb-16 text-center sm:pb-24 short:py-4">
        <img class="w-full max-w-2xl short:hidden" width="720" height="320" src={tavern} alt="" />
        <h1
            class="mt-6 font-display text-[clamp(2rem,5vw,3.75rem)] leading-tight tracking-tight short:mt-0 short:text-3xl"
        >
            Welcome to the tavern
        </h1>
        <p class="mt-4 max-w-md text-base leading-relaxed text-muted text-balance sm:text-lg">
            You’re previewing the new interface. Open the current version to continue your conversations.
        </p>
        <a
            href="/"
            class="mt-8 short:mt-4 inline-flex min-h-12 items-center justify-center gap-3 rounded-xl bg-peach px-6 py-3 font-semibold text-ink transition-colors hover:bg-[#ffad94]"
        >
            Open current interface <ArrowRight size={19} />
        </a>
    </main>
</div>

<Toaster theme="dark" />
