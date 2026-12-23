<script lang="ts">
    import ArrowRight from '@lucide/svelte/icons/arrow-right';
    import BookOpen from '@lucide/svelte/icons/book-open';
    import ChevronDown from '@lucide/svelte/icons/chevron-down';
    import ContactRound from '@lucide/svelte/icons/contact-round';
    import Search from '@lucide/svelte/icons/search';
    import Ellipsis from '@lucide/svelte/icons/ellipsis';
    import History from '@lucide/svelte/icons/history';
    import Image from '@lucide/svelte/icons/image';
    import LayoutGrid from '@lucide/svelte/icons/layout-grid';
    import SlidersHorizontal from '@lucide/svelte/icons/sliders-horizontal';
    import Smile from '@lucide/svelte/icons/smile';
    import Type from '@lucide/svelte/icons/type';
    import UserCog from '@lucide/svelte/icons/user-cog';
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
    import { chatLink, chatTarget, ownerName, portrait, type Target } from './chat.ts';
    import { finishChats, hasUnsavedChats, loadChat } from './chat-session.svelte.ts';
    import ChatActions from './ChatActions.svelte';
    import Chat from './Chat.svelte';
    import Portrait from './Portrait.svelte';
    import RecentChats from './RecentChats.svelte';
    import mark from './oni.svg';

    const connection = new Connection();
    const tools = [
        [SlidersHorizontal, 'AI response configuration'],
        [Plug, 'API connections'],
        [Type, 'AI response formatting'],
        [BookOpen, 'World Info'],
        [UserCog, 'User settings'],
        [Image, 'Backgrounds'],
        [LayoutGrid, 'Extensions'],
        [Smile, 'Persona management'],
        [ContactRound, 'Characters'],
    ] as const;
    type Panel = '#about' | '#connections' | '#characters' | '#history' | '#search' | '#drawers' | '';
    let panel = $state<Panel>('');

    let query = $state('');
    const target = $derived(chatTarget(query));
    let actions = $state<ChatActions>();
    let busy = $state(false);
    let revision = $state(0);
    let attempt = $state(0);
    const chat = $derived.by(() => {
        void attempt;
        if (target) return loadChat(target, getAbortSignal(), connection);
    });

    function readLocation() {
        const [hash, params = ''] = location.hash.split('?');
        query = chatTarget(params) ? params : '';
        panel =
            hash === '#about' ||
            hash === '#connections' ||
            hash === '#characters' ||
            ((hash === '#history' || hash === '#search' || hash === '#drawers') && query)
                ? hash
                : '';
        if ((panel === '#connections' || panel === '#characters' || query) && !connection.ready) void connection.load();
        if (hash && hash !== '#home' && !panel && !(hash === '#chat' && query)) {
            query = '';
            history.replaceState(null, '', location.pathname + location.search);
            toast.info('That page isn’t available in the preview yet.');
        }
    }

    function setPanel(next: Panel) {
        const page = location.pathname + location.search;
        const suffix = query ? '?' + query : '';
        if (next) {
            if (panel) history.replaceState(history.state, '', next + suffix);
            else history.pushState({ fromHome: true }, '', next + suffix);
        } else if (history.state?.fromHome) {
            history.back();
            return;
        } else {
            history.replaceState(null, '', query ? '#chat' + suffix : page);
        }
        readLocation();
    }

    function changed(next: Target | undefined, previous?: Target) {
        revision++;
        if (previous && (!target || chatLink(target) !== chatLink(previous))) return;
        const hash = next ? chatLink(next) : '#home';
        if (previous || panel) history.replaceState(null, '', hash);
        else history.pushState(null, '', hash);
        readLocation();
    }

    async function handoff(event: MouseEvent) {
        const settings = connection.pending;
        if (!settings && !hasUnsavedChats()) return;
        event.preventDefault();
        if (!(await finishChats())) {
            toast.error('A chat has unsaved messages. Retry the save before switching.');
            return;
        }
        if (!settings || (await settings)) location.assign('/');
        else if (!panel) setPanel('#connections');
    }

    function beforeUnload(event: BeforeUnloadEvent) {
        if (busy || connection.dirty || connection.pending || hasUnsavedChats()) event.preventDefault();
    }

    onMount(readLocation);
</script>

<svelte:window
    onpopstate={readLocation}
    onstorage={() => connection.checkTab()}
    onpageshow={() => connection.checkTab()}
    onbeforeunload={beforeUnload}
/>

{#snippet characters()}
    <Drawer
        title="Characters"
        triggerLabel={target ? 'Characters' : 'Choose a character'}
        right
        open={panel === '#characters'}
        onOpenChange={(open) => setPanel(open ? '#characters' : '')}
    >
        {#snippet trigger()}
            {#if target}
                <ContactRound size={21} class="hidden sm:block" />
                <Portrait
                    src={target.avatar ? portrait(target.avatar) : undefined}
                    name={ownerName(target.avatar, target.group)}
                    size="size-[34px] sm:hidden"
                />
            {:else}
                <span class="flex items-center gap-2 px-2 font-medium text-accent">
                    <ContactRound size={19} /> Choose a character
                </span>
            {/if}
        {/snippet}
        {#if actions}
            {#await import('./CharacterLibrary.svelte')}
                <p role="status" class="p-3 text-soft">Loading characters…</p>
            {:then library}
                <library.default
                    {connection}
                    current={target?.avatar}
                    openChat={actions.openChat}
                    showBackups={actions.showBackups}
                    {busy}
                />
            {:catch}
                <p role="alert" class="p-3 text-accent">Could not open characters. Reload the page and try again.</p>
            {/await}
        {/if}
    </Drawer>
{/snippet}

<div
    class="fixed inset-0 -z-10 bg-cover bg-center"
    style:background-image={'url("/backgrounds/' + encodeURIComponent(connection.background) + '")'}
></div>
<div
    inert={busy}
    class="mx-auto flex h-[calc(100dvh-env(safe-area-inset-top)-env(safe-area-inset-bottom))] max-w-(--sheldWidth) flex-col bg-chat shadow-xl backdrop-blur-(--chat-blur) sm:border-x sm:border-edge"
>
    <header class="flex shrink-0 items-center border-b border-edge bg-glass px-1 sm:flex-wrap sm:px-0">
        {#if !target}
            <div class="mr-auto flex h-14 items-center gap-2 pl-2 sm:pl-5">
                <img src={mark} alt="" width="32" height="32" />
                <span class="font-semibold tracking-tight">OniTavern</span>
                <span class="rounded-lg bg-accent/12 px-2 py-1 text-[13px] text-accent">Preview</span>
            </div>
        {/if}
        <nav class={['flex h-14 items-center', target && 'justify-evenly sm:w-full']} aria-label="Drawers">
            {#each tools as [Icon, title] (title)}
                {#if Icon === Plug}
                    <Drawer
                        title="API connections"
                        open={panel === '#connections'}
                        onOpenChange={(open) => setPanel(open ? '#connections' : '')}
                    >
                        {#snippet trigger()}
                            <Plug size={20} /> <span class={target ? 'sr-only' : 'max-sm:sr-only'}>Connections</span>
                        {/snippet}
                        <ConnectionForm {connection} {handoff} />
                    </Drawer>
                {:else if target && Icon !== ContactRound}
                    <span
                        class="hidden size-11 place-items-center text-soft/55 sm:grid"
                        title={title + ' is in the current interface'}
                    >
                        <Icon size={21} strokeWidth={1.75} />
                    </span>
                {/if}
            {/each}
            {#if target}
                <div class="sm:hidden">
                    <Drawer
                        title="All drawers"
                        open={panel === '#drawers'}
                        onOpenChange={(open) => setPanel(open ? '#drawers' : '')}
                    >
                        {#snippet trigger()}<LayoutGrid size={20} />{/snippet}
                        {#each tools as [Icon, title] (title)}
                            <button
                                class="flex min-h-11 w-full items-center gap-3 text-left enabled:text-accent disabled:cursor-default disabled:text-soft/70"
                                disabled={Icon !== Plug && Icon !== ContactRound}
                                onclick={() => setPanel(Icon === Plug ? '#connections' : '#characters')}
                            >
                                <Icon size={20} /> {title}
                            </button>
                        {/each}
                        <a href="/" onclick={handoff} class="mt-3 flex min-h-11 items-center gap-2 text-sm text-accent">
                            Open current interface for all drawers <ArrowRight size={17} />
                        </a>
                    </Drawer>
                </div>
                {@render characters()}
            {/if}
        </nav>

        {#if target}
            <button
                type="button"
                onclick={() => setPanel(target?.avatar ? '#search' : '#history')}
                class="flex h-14 min-w-0 flex-1 items-center gap-2 rounded-lg text-left sm:ml-6 sm:gap-3"
                title="Switch chat"
            >
                <Portrait
                    src={target.avatar ? portrait(target.avatar) : undefined}
                    name={ownerName(target.avatar, target.group)}
                    size="hidden sm:grid sm:size-[38px]"
                />
                <span class="min-w-0">
                    <span class="block truncate text-[15px] font-semibold tracking-tight">
                        {#await chat}
                            {ownerName(target.avatar, target.group)}
                        {:then loaded}
                            {loaded?.name}
                        {:catch}
                            {ownerName(target.avatar, target.group)}
                        {/await}
                    </span>
                    <span class="block truncate text-[13px] text-soft">{target.file}</span>
                </span>
                <ChevronDown size={16} class="shrink-0 text-soft" />
            </button>
            {#if target.avatar}
                <button
                    class="drawer-action sm:size-11"
                    aria-label="Search chats"
                    title="Search chats"
                    onclick={() => setPanel('#search')}
                >
                    <Search size={19} />
                </button>
            {/if}
            <Drawer
                title={panel === '#search' ? 'Chats with ' + ownerName(target.avatar) : 'Chat history'}
                right
                open={panel === '#history' || panel === '#search'}
                onOpenChange={(open) => setPanel(open ? '#history' : '')}
            >
                {#snippet trigger()}<History size={20} />{/snippet}
                <a href="#home" class="mb-2 flex min-h-11 items-center gap-2 text-sm text-soft hover:text-ink">
                    All recent chats <ArrowRight size={16} />
                </a>
                {#if actions}
                    <RecentChats {actions} {revision} current={target} search={panel === '#search'} />
                {/if}
            </Drawer>
            <button
                aria-label="Chat options"
                title="Chat options"
                class="drawer-action mr-1 sm:mr-3 sm:size-11"
                onclick={() => target && actions?.showOptions(target)}
            >
                <Ellipsis size={20} />
            </button>
        {/if}
        <div class="sm:mr-3" hidden={!!target}>
            <Dialog.Root open={panel === '#about'} onOpenChange={(open) => setPanel(open ? '#about' : '')}>
                <Dialog.Trigger
                    class="flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-lg px-2 text-sm text-soft hover:bg-ink/8 hover:text-ink"
                >
                    <Info size={18} /><span class="max-sm:sr-only">About</span>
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
                                changes it in both places. You can choose a character, manage chats and send messages in
                                supported solo chats. Open the current interface to edit or import characters.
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
        </div>
    </header>

    {#if target && chat}
        {#await chat}
            <p class="flex-1 p-6 text-center text-soft" role="status">Loading chat…</p>
        {:then loaded}
            {#key loaded}
                <Chat chat={loaded} {target} {connection} {handoff} />
            {/key}
        {:catch}
            <div class="flex flex-1 flex-col items-center justify-center gap-4 p-5 text-center">
                <p role="alert">Could not open this chat. It may be empty or unavailable.</p>
                <button class="primary" onclick={() => attempt++}>Try again</button>
                <a href="#home" class="text-accent">Back to recent chats</a>
            </div>
        {/await}
    {:else}
        <main class="min-h-0 flex-1 overflow-y-auto p-4 text-center sm:px-10">
            <h1 class="mt-7 text-xl font-semibold tracking-tight">Welcome to the tavern</h1>
            <p class="mx-auto mt-3 max-w-sm text-balance text-soft">Start a new chat or pick up where you left off.</p>
            <div class="mx-auto mt-5 w-fit rounded-lg bg-accent/12">
                {@render characters()}
            </div>
            <section class="mx-auto mt-7 max-w-lg text-left" aria-label="Recent chats">
                <h2 class="mb-1 px-3 font-semibold">Recent chats</h2>
                {#if actions}
                    <RecentChats {actions} {revision} />
                {/if}
            </section>
            <div class="my-4 flex flex-col items-center">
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
            </div>
        </main>
    {/if}
</div>

<ChatActions bind:this={actions} {connection} current={target} session={chat} bind:busy {changed} />
<Toaster theme="dark" toastOptions={{ classes: { actionButton: 'min-h-11 min-w-11' } }} />
