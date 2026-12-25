<script lang="ts">
    import ArrowRight from '@lucide/svelte/icons/arrow-right';
    import BookOpen from '@lucide/svelte/icons/book-open';
    import ChevronDown from '@lucide/svelte/icons/chevron-down';
    import ContactRound from '@lucide/svelte/icons/contact-round';
    import Ellipsis from '@lucide/svelte/icons/ellipsis';
    import Menu from '@lucide/svelte/icons/menu';
    import MessagesSquare from '@lucide/svelte/icons/messages-square';
    import Zap from '@lucide/svelte/icons/zap';
    import Regex from '@lucide/svelte/icons/regex';
    import Settings from '@lucide/svelte/icons/settings';
    import SlidersHorizontal from '@lucide/svelte/icons/sliders-horizontal';
    import Info from '@lucide/svelte/icons/info';
    import Plug from '@lucide/svelte/icons/plug';
    import { Dialog, DropdownMenu } from 'bits-ui';
    import { getAbortSignal, onMount, tick } from 'svelte';
    import { MediaQuery, SvelteURL } from 'svelte/reactivity';
    import { Toaster, toast } from 'svelte-sonner';
    import { api } from './api.ts';
    import type { CommandShell } from './command-host.ts';
    import { openEvents, triggered } from './quick-events.ts';
    import type { Connection } from './connection.svelte.ts';
    import { markdownShortcut } from './chat-shortcuts.ts';
    import { cardNames, editedCards, type Character } from './characters.ts';
    import Drawer from './Drawer.svelte';
    import type { OpenBook } from './lore-files.ts';
    import type Lorebooks from './Lorebooks.svelte';
    import { editedGroups, chatLink, chatTarget, ownerName, portrait, type Target } from './chat.ts';
    import { finishChats, hasUnsavedChats, loadChat, type ChatSession } from './chat-session.svelte.ts';
    import CommandDialog from './CommandDialog.svelte';
    import ChatActions from './ChatActions.svelte';
    import RegexConsent from './RegexConsent.svelte';
    import { setAvatarStyle } from './Portrait.svelte';
    import RecentChats from './RecentChats.svelte';
    import mark from './oni.svg';
    import type { ChoosePersona } from './personas.ts';
    import type { PersonaData } from '../../shared/contracts/settings.ts';
    import Portrait from './Portrait.svelte';
    import { displaySettings, toastPosition } from './appearance.ts';
    import { string } from './fields.ts';
    import { backgroundImage, backgroundSettings } from './backgrounds.ts';

    let { connection, startPanel }: { connection: Connection; startPanel: '#connections' | '#characters' | '' } =
        $props();
    let guiding = $state(false);
    const power = $derived(connection.settings?.power_user);
    const skipCSS = new URLSearchParams(location.search).has('no-css');
    const customCSS = $derived(skipCSS || power?.custom_css_enabled === false ? '' : string(power?.custom_css));
    $effect(() => {
        if (connection.settings) displaySettings(power);
    });
    $effect(() => {
        if (!customCSS) return;
        const style = document.createElement('style');
        style.id = 'custom-style';
        style.textContent = customCSS;
        document.head.append(style);
        return () => style.remove();
    });
    setAvatarStyle(() => connection.avatarStyle);
    const sections = [
        ['#history', 'Chats', MessagesSquare],
        ['#characters', 'Characters', ContactRound],
        ['#connections', 'AI', SlidersHorizontal],
        ['#lorebooks', 'Lorebooks', BookOpen],
        ['#settings', 'Settings', Settings],
    ] as const;
    type Panel = (typeof sections)[number][0] | '#about' | '#search' | '#drawers' | '';
    let panel = $state<Panel>('');
    const active = $derived(panel === '#search' ? '#history' : panel);
    const title = $derived(
        panel === '#about' ? 'About this preview' : (sections.find(([id]) => id === active)?.[1] ?? 'Menu'),
    );
    const sidebar = new MediaQuery('(min-width: 840px) and (min-height: 282px) and (hover: hover) and (pointer: fine)');
    let viewport = $state(0);
    let chatWidth = $state(0);
    // The drawer ends at 392px. Leave a 12px gap at each side of the chat.
    const docked = $derived(sidebar.current && chatWidth > 0 && viewport >= chatWidth + 416);
    let menuButton = $state<HTMLButtonElement | null>(null);
    let returnTo: HTMLElement | undefined;
    let query = $state('');
    const target = $derived(chatTarget(query));
    const storedChat = $derived(target?.avatar || target?.group ? target : undefined);
    let actions = $state<ChatActions>();
    let books = $state<ReturnType<typeof Lorebooks>>();
    let busy = $state(false);
    let cssDraft = $state<{ text: string; original: string }>();
    let settingsDialog = $state<'Regex' | 'Quick Replies' | 'Background'>();
    let regexCard = $state.raw<Character>();
    let revision = $state(0);
    let editor = $state.raw<Character | null>();
    let importing = $state.raw<Character | null>();
    let groups = $state<string | null>();
    let personas = $state.raw<Character | null>();
    let choice = $state.raw<{ ids: string[]; data: PersonaData; select: (id: string) => void }>();
    const choosePersona: ChoosePersona = (ids, data, signal) =>
        new Promise((resolve) => {
            const cancel = () => select('');
            function select(id: string) {
                signal.removeEventListener('abort', cancel);
                choice = undefined;
                resolve(id);
            }
            choice = { ids, data, select };
            signal.addEventListener('abort', cancel, { once: true });
        });
    let started = false;
    let startup: Promise<void> | undefined;
    const shell: CommandShell = {
        async opened(session) {
            await startup;
            if (!session.view || !session.metadata || session.unsupportedMessages) return;
            const events = openEvents(session);
            if (!started) events.unshift('executeOnStartup');
            started = true;
            if (events.some((event) => triggered(connection, event, session).length))
                session.runCommand(connection, shell, { events });
        },
        choosePersona,
        editCharacter: (card) => (editor = card),
        refresh: () => revision++,
        showChats: () => setPanel('#search'),
        async closeDrawer() {
            if (!panel) return;
            // Wait for Back before a second command can undo the chat navigation as well.
            const closed = history.state?.fromHome
                ? new Promise<void>((resolve) => window.addEventListener('popstate', () => resolve(), { once: true }))
                : undefined;
            setPanel('');
            await closed;
        },
        show(next) {
            // A script can navigate behind a docked lorebook with unsaved edits.
            if (panel === '#lorebooks' && books?.dirty()) {
                history.replaceState(null, '', panel + (next ? chatLink(next).slice('#chat'.length) : ''));
                readLocation();
                revision++;
            } else changed(next, target);
            attempt++;
        },
    };
    let attempt = $state(0);
    const chat = $derived.by(() => {
        void attempt;
        if (target) return loadChat(target, getAbortSignal(), connection, choosePersona);
    });

    let currentChat = $state.raw<ChatSession>();
    $effect(() => {
        const signal = getAbortSignal();
        currentChat = undefined;
        void chat?.then(
            (opened) => {
                if (!signal.aborted) currentChat = opened;
            },
            () => {}, // The chat view shows the load error.
        );
    });
    const background = $derived(backgroundSettings(connection.settings));
    const lock = $derived.by(() => {
        // Chat metadata is written in place by the single chat writer.
        void currentChat?.pending;
        return string(currentChat?.metadata?.custom_background);
    });
    const image = $derived(backgroundImage(lock || background.url));

    function readLocation(traversed = false) {
        const previous = panel;
        const [hash, params = ''] = location.hash.split('?');
        if (previous === '#lorebooks' && hash !== previous && books && !books.canClose()) {
            // Cancel Back by returning to the drawer. Switching drawers replaced the current entry.
            const restore = previous + (query ? '?' + query : '');
            if (traversed) history.pushState({ fromHome: true }, '', restore);
            else history.replaceState(history.state, '', restore);
            return;
        }
        query = chatTarget(params) ? params : '';
        panel =
            sections.find(([id]) => id === hash)?.[0] ??
            (hash === '#about' || hash === '#drawers' || (hash === '#search' && query) ? hash : '');
        if (previous === '#connections' && panel !== previous) guiding = false;
        // Escape can dismiss the popover before Back removes inert from its opener.
        if (previous && !panel) {
            void tick().then(() => {
                const focused = document.activeElement;
                // A click in the chat can dismiss a docked drawer. Keep focus where the user clicked.
                if (!docked || focused === document.body || focused?.closest('.drawer'))
                    returnTo?.focus({ preventScroll: true });
            });
        }
        if (!connection.ready) void connection.load();
        if (hash && hash !== '#home' && !panel && !(hash === '#chat' && query)) {
            query = '';
            history.replaceState(null, '', location.pathname + location.search);
            toast.info('That page isn’t available in the preview yet.');
        }
    }

    function setPanel(next: Panel, trigger?: HTMLElement | null) {
        if (next && (!panel || document.activeElement?.closest('.sidebar')))
            returnTo = trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : undefined);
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

    function cardChanged(avatar: string, name?: string) {
        if (name) cardNames.set(avatar, name);
        else cardNames.delete(avatar);
        editedCards.set(avatar, Date.now());
        if (!name && target?.avatar === avatar) changed(undefined, target);
        else revision++;
    }

    async function renameBook(source: OpenBook, name: string) {
        const session = await chat;
        if (busy || session?.hasDraft || hasUnsavedChats())
            throw new Error('Finish saving and send or clear your draft before renaming a book.');
        busy = true;
        try {
            await connection.renameBook(source, name);
        } finally {
            // Even a lost reply may have changed the open chat's revision.
            if (session?.world === source.name) attempt++;
            busy = false;
        }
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

    function finishSetup() {
        // The user can leave AI before the save finishes.
        if (guiding) setPanel('#characters');
    }

    function unsaved() {
        return busy || cssDraft || books?.dirty() || connection.dirty || connection.pending || hasUnsavedChats();
    }

    async function signOut() {
        if (unsaved() || connection.generating || currentChat?.hasDraft) {
            toast.error('Finish saving and send or clear your draft before signing out.');
            return;
        }
        if (!confirm('Sign out of this account?')) return;
        busy = true;
        try {
            await api('POST /api/users/logout', {});
            const url = new SvelteURL(location.href);
            url.pathname = '/next/login';
            url.searchParams.set('noauto', 'true');
            url.hash = '';
            busy = false;
            location.replace(url);
        } catch {
            busy = false;
            toast.error('Could not sign out. Reload to check your session.');
        }
    }

    function beforeUnload(event: BeforeUnloadEvent) {
        if (unsaved()) event.preventDefault();
    }

    onMount(() => {
        readLocation();
        if (startPanel && !panel && !target) {
            guiding = startPanel === '#connections';
            setPanel(startPanel);
        }
        // On the welcome screen there is no chat writer yet. Run global startup
        // scripts against a temporary session, before opening a saved chat.
        startup = Promise.resolve(connection.loading).then(async () => {
            if (target) return;
            started = true;
            if (!triggered(connection, 'executeOnStartup').length) return;
            const home = { avatar: '', file: 'Temporary chat' };
            const session = await loadChat(home, new AbortController().signal, connection, choosePersona);
            session.view = {
                target: home,
                shell,
                connection,
                output: async (_, text) => {
                    toast.info(text);
                },
                displayed: () => undefined,
                reasoningVisibility: async () => {},
                reveal: async () => {},
            };
            session.runCommand(connection, shell, { events: ['executeOnStartup'] });
            await session.pending;
            if (session.error) toast.error(session.error);
        });
    });
</script>

<svelte:document
    onkeydown={(event) => {
        if (power?.enable_md_hotkeys) markdownShortcut(event);
    }}
/>

<svelte:window
    bind:innerWidth={viewport}
    onpopstate={() => readLocation(true)}
    onstorage={() => connection.checkTab()}
    onpageshow={() => connection.checkTab()}
    onbeforeunload={beforeUnload}
/>

<div
    id="bg1"
    class={['fixed inset-0 -z-10 bg-cover bg-no-repeat', background.fitting]}
    style:background-image={image ? 'url("' + image + '")' : 'none'}
></div>

{#if sidebar.current}
    <nav class={['sidebar', panel && 'has-drawer']} aria-label="Main" inert={busy}>
        {#each sections as [id, label, Icon] (id)}
            <button title={label} aria-expanded={active === id} onclick={() => setPanel(active === id ? '' : id)}>
                <Icon size={18} strokeWidth={1.75} class="shrink-0" />
                <span>{label}</span>
            </button>
        {/each}
    </nav>
{/if}

<Drawer {title} open={!!panel} desktop={sidebar.current} {docked} {busy} close={() => setPanel('')}>
    {#if panel === '#characters' && actions}
        {#await import('./CharacterLibrary.svelte')}
            <p role="status" class="p-3 text-soft">Loading characters…</p>
        {:then library}
            {#key revision}
                <library.default
                    {connection}
                    current={target?.avatar}
                    openChat={actions.openChat}
                    edit={(card) => (editor = card)}
                    showImport={() => (importing = null)}
                    showGroups={() => (groups = null)}
                    showPersonas={() => (personas = null)}
                    {busy}
                />
            {/key}
        {:catch}
            <p role="alert" class="p-3 text-accent">Could not open characters. Reload the page and try again.</p>
        {/await}
    {:else if active === '#history' && actions}
        <RecentChats {actions} {revision} current={storedChat} drawer search={panel === '#search'} />
        {#if target}
            <a href="#home" class="mt-3 flex min-h-11 items-center gap-2 px-2 text-sm text-soft hover:text-ink">
                Back to welcome <ArrowRight size={16} />
            </a>
        {:else}
            <button class="chat-option text-accent" onclick={() => setPanel('#characters')}>
                <ContactRound size={17} /> Choose a character
            </button>
        {/if}
    {:else if panel === '#connections'}
        {#await import('./ConnectionForm.svelte')}
            <p role="status" class="text-soft">Loading connection…</p>
        {:then form}
            <form.default {connection} {handoff} avatar={target?.avatar} next={guiding ? finishSetup : undefined} />
        {:catch}
            <p role="alert">Could not open AI. Reload the page and try again.</p>
        {/await}
    {:else if panel === '#lorebooks'}
        {#await import('./Lorebooks.svelte')}
            <p role="status" class="text-soft">Loading lorebooks…</p>
        {:then library}
            <library.default {connection} {renameBook} bind:this={books} />
        {:catch}
            <p role="alert">Could not open lorebooks. Reload the page and try again.</p>
        {/await}
    {:else if panel === '#settings'}
        {#await import('./Appearance.svelte')}
            <p role="status">Loading appearance…</p>
        {:then appearance}
            <appearance.default
                {connection}
                {skipCSS}
                bind:css={cssDraft}
                {image}
                locked={!!lock}
                openBackground={() => (settingsDialog = 'Background')}
            />
        {:catch}
            <p role="alert">Could not load appearance. Reload the page and try again.</p>
        {/await}
        <h3 class="mt-1 mb-2 px-2 font-semibold">Automation</h3>
        <button
            class="chat-option"
            disabled={!connection.ready || !!connection.loading}
            onclick={() => (settingsDialog = 'Regex')}
        >
            <Regex size={18} class="shrink-0 text-accent" />
            <span>Regex<span class="block text-[13px] text-soft">Find and replace text with scripts</span></span>
        </button>
        <button
            class="chat-option mb-4"
            disabled={!connection.ready || !!connection.loading || !connection.extensionsEnabled}
            onclick={() => (settingsDialog = 'Quick Replies')}
        >
            <Zap size={18} class="shrink-0 text-accent" />
            <span>
                Quick Replies<span class="block text-[13px] text-soft">
                    Reuse messages and run scripts automatically
                </span>
            </span>
        </button>
        {#if connection.accountsEnabled}
            <button class="chat-option mb-3" onclick={signOut}>Sign out</button>
        {/if}
        <p class="text-soft">Other settings are available in the current interface.</p>
        {@render currentInterface()}
        <button class="chat-option text-sm text-soft" onclick={() => setPanel('#about')}>
            <Info size={17} /> About this preview
        </button>
    {:else if panel === '#about'}
        <p>
            This preview shares your settings with the current interface. Saving a Custom connection changes it in both
            places. You can create, import and edit characters, manage personas and groups, and send messages in solo
            and group chats.
        </p>
        <p class="mt-4 text-soft">
            To come back, bookmark this page or add it to your home screen from your browser’s menu.
        </p>
        <div class="mt-5 flex flex-wrap items-baseline justify-between gap-2 border-t border-edge pt-4 text-sm">
            <span class="text-soft">Server version</span>
            <span aria-live="polite">
                {#await api('GET /version', { signal: getAbortSignal() })}
                    Loading…
                {:then version}
                    {version.pkgVersion}
                    {#if version.gitRevision}<code class="ml-1 text-soft">{version.gitRevision}</code>{/if}
                {:catch}
                    Unavailable
                {/await}
            </span>
        </div>
    {:else if panel === '#drawers'}
        {#each sections as [id, label, Icon] (id)}
            <button class="chat-option" onclick={() => setPanel(id)}><Icon size={18} /> {label}</button>
        {/each}
    {/if}
</Drawer>

{#snippet currentInterface()}
    <a
        href="/"
        onclick={handoff}
        class="mt-2 inline-flex min-h-11 items-center gap-2 px-2 text-sm text-accent hover:underline"
    >
        Open current interface <ArrowRight size={17} />
    </a>
{/snippet}

<div
    inert={busy || (!!panel && !docked)}
    id="chat"
    bind:offsetWidth={chatWidth}
    class={[
        'chat-shell flex h-[calc(100dvh-env(safe-area-inset-top)-env(safe-area-inset-bottom))] flex-col bg-chat shadow-xl backdrop-blur-(--chat-blur) sm:border-x sm:border-edge',
        sidebar.current && 'with-sidebar',
        target && 'open-chat',
        docked && panel && 'with-drawer',
    ]}
>
    {#if !sidebar.current}
        <header
            class="grid h-[52px] shrink-0 grid-cols-[44px_minmax(0,1fr)_44px] items-center border-b border-edge bg-glass px-2.5"
        >
            <DropdownMenu.Root>
                <DropdownMenu.Trigger
                    bind:ref={menuButton}
                    aria-label="Menu"
                    class="drawer-action sm:size-11 data-[state=open]:bg-accent/12 data-[state=open]:text-accent"
                >
                    <Menu size={21} />
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                    <DropdownMenu.Content
                        align="start"
                        sideOffset={5}
                        collisionPadding={8}
                        onCloseAutoFocus={(event) => {
                            if (panel) event.preventDefault();
                        }}
                        class="z-20 w-[min(230px,calc(100vw-20px))] rounded-[14px] border border-edge bg-glass p-1.5 shadow-xl backdrop-blur-md"
                    >
                        {#each target ? sections.slice(1) : sections as [id, label, Icon] (id)}
                            <DropdownMenu.Item
                                class="flex min-h-[46px] cursor-pointer items-center gap-3 rounded-lg px-3 text-[15px] font-medium data-highlighted:bg-ink/8"
                                onSelect={() => setPanel(id, menuButton)}
                            >
                                <Icon size={19} class="text-soft" />{label}
                            </DropdownMenu.Item>
                        {/each}
                    </DropdownMenu.Content>
                </DropdownMenu.Portal>
            </DropdownMenu.Root>
            {#if target}
                {const fallback = $derived(ownerName(target.avatar, target.group))}
                <button
                    class="flex h-11 max-w-full items-center gap-1.5 justify-self-center rounded-lg px-2 font-semibold hover:bg-ink/6"
                    onclick={() => setPanel('#history')}
                >
                    <span class="sr-only">Chats with</span><span class="truncate">
                        {#await chat}
                            {fallback}
                        {:then loaded}
                            {ownerName(target.avatar, target.group, loaded?.name)}
                        {:catch}
                            {fallback}
                        {/await}
                    </span>
                    <ChevronDown size={16} class="shrink-0 text-soft" />
                </button>
                {#if storedChat}
                    <button
                        aria-label="Chat options"
                        class="drawer-action sm:size-11"
                        onclick={() => storedChat && actions?.showOptions(storedChat)}
                    >
                        <Ellipsis size={20} />
                    </button>
                {/if}
            {:else}
                <strong class="justify-self-center font-semibold">OniTavern</strong>
                <button aria-label="About" class="drawer-action sm:size-11" onclick={() => setPanel('#about')}>
                    <Info size={19} />
                </button>
            {/if}
        </header>
    {/if}
    {#if target && chat}
        {#await Promise.all([chat, import('./Chat.svelte')])}
            <p class="flex-1 p-6 text-center text-soft" role="status">Loading chat…</p>
        {:then [loaded, view]}
            {#key loaded}
                <view.default
                    chat={loaded}
                    openQuickReplies={() => (settingsDialog = 'Quick Replies')}
                    onRegexCard={(card) => (regexCard = card)}
                    openAI={() => setPanel('#connections')}
                    {shell}
                    {target}
                    {connection}
                    {handoff}
                    retry={() => attempt++}
                />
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
            {#if sidebar.current}
                <div class="flex items-center justify-center gap-2 pt-5 text-sm text-soft">
                    <img src={mark} alt="" width="28" height="28" /> OniTavern
                    <span class="rounded-lg bg-accent/12 px-2 py-1 text-[13px] text-accent">Preview</span>
                </div>
            {/if}
            <h1 class="mt-7 text-xl font-semibold tracking-tight">Welcome to the tavern</h1>
            <p class="mx-auto mt-3 max-w-sm text-balance text-soft">Start a new chat or pick up where you left off.</p>
            <button
                class="mx-auto mt-5 flex min-h-11 items-center gap-2 rounded-lg bg-accent/12 px-4 font-medium text-accent hover:bg-accent/20"
                onclick={() => setPanel('#characters')}
            >
                <ContactRound size={19} /> Choose a character
            </button>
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
                {@render currentInterface()}
                {#if sidebar.current}
                    <button
                        class="inline-flex min-h-11 items-center gap-2 px-2 text-sm text-soft hover:text-ink"
                        onclick={() => setPanel('#about')}
                    >
                        <Info size={16} /> About
                    </button>
                {/if}
            </div>
        </main>
    {/if}
</div>

<ChatActions
    bind:this={actions}
    editGroup={(id) => (groups = id)}
    {connection}
    current={storedChat}
    session={chat}
    bind:busy
    {changed}
/>
{#if choice}
    <Dialog.Root
        open
        onOpenChange={(open) => {
            if (!open) choice?.select('');
        }}
    >
        <Dialog.Portal>
            <Dialog.Overlay class="fixed inset-0 z-30 bg-black/55" />
            <Dialog.Content
                class="fixed top-1/2 left-1/2 z-30 max-h-[90dvh] w-[min(24rem,94vw)] -translate-1/2 overflow-auto rounded-2xl border border-edge bg-glass p-5 shadow-xl"
            >
                <Dialog.Title class="font-semibold">Who are you writing as?</Dialog.Title>
                <Dialog.Description class="my-3 text-sm text-soft">
                    Several personas are connected to this {target?.group ? 'group' : 'character'}.
                </Dialog.Description>
                {#each choice.ids as id (id)}
                    <button class="chat-option" onclick={() => choice?.select(id)}>
                        <Portrait src={portrait(id, true)} name={choice.data.personas[id]} size="size-9" />
                        {choice.data.personas[id]} {choice.data.persona_descriptions[id].title ?? ''}
                    </button>
                {/each}
                <button class="chat-option text-soft" onclick={() => choice?.select('')}>Use default</button>
            </Dialog.Content>
        </Dialog.Portal>
    </Dialog.Root>
{:else if settingsDialog && connection.settings}
    {#await
        settingsDialog === 'Regex'
            ? import('./RegexEditor.svelte')
            : settingsDialog === 'Background'
              ? import('./Backgrounds.svelte')
              : import('./QuickReplies.svelte')
    }
        <p role="status" class="fixed bottom-4 left-4 z-30 rounded-lg bg-glass p-3">Loading {settingsDialog}…</p>
    {:then dialog}
        <dialog.default
            {connection}
            {target}
            session={chat}
            settings={connection.settings}
            close={() => (settingsDialog = undefined)}
        />
    {:catch}
        <button class="fixed bottom-4 left-4 z-30 rounded-lg bg-glass p-3" onclick={() => (settingsDialog = undefined)}>
            Could not load {settingsDialog}. Dismiss
        </button>
    {/await}
{:else if groups !== undefined && actions}
    {#await import('./Groups.svelte')}
        <p role="status" class="fixed bottom-4 left-4 z-30 rounded-lg bg-glass p-3">Loading groups…</p>
    {:then dialog}
        <dialog.default
            {connection}
            current={target}
            session={chat}
            editId={groups ?? undefined}
            close={() => (groups = undefined)}
            openChat={actions.openGroup}
            editCard={(card) => {
                groups = undefined;
                editor = card;
            }}
            changed={(id, deleted) => {
                editedGroups.set(id, Date.now());
                if (deleted && target?.group === id) changed(undefined, target);
                else revision++;
            }}
        />
    {:catch}
        <button class="primary fixed bottom-4 left-4 z-30" onclick={() => (groups = undefined)}>
            Groups unavailable. Dismiss
        </button>
    {/await}
{:else if personas !== undefined}
    {#await import('./Personas.svelte')}
        <p role="status" class="fixed bottom-4 left-4 z-30 rounded-lg bg-glass p-3">Loading personas…</p>
    {:then dialog}
        <dialog.default
            {connection}
            {target}
            session={chat}
            card={personas ?? undefined}
            close={() => (personas = undefined)}
        />
    {:catch}
        <button class="primary fixed bottom-4 left-4 z-30" onclick={() => (personas = undefined)}>
            Personas unavailable. Dismiss
        </button>
    {/await}
{:else if importing !== undefined}
    {#await import('./CardImport.svelte')}
        <p role="status" class="fixed bottom-4 left-4 z-30 rounded-lg bg-glass p-3">Opening import…</p>
    {:then dialog}
        <dialog.default
            {connection}
            replace={importing ?? undefined}
            close={(refresh) => {
                importing = undefined;
                if (refresh) revision++;
            }}
        />
    {:catch}
        <button class="primary fixed bottom-4 left-4 z-30" onclick={() => (importing = undefined)}>
            Import unavailable. Dismiss
        </button>
    {/await}
{:else if editor !== undefined && actions}
    {#await import('./CardEditor.svelte')}
        <p role="status" class="fixed bottom-4 left-4 z-30 rounded-lg bg-glass p-3">Loading editor…</p>
    {:then dialog}
        <dialog.default
            {connection}
            card={editor ?? undefined}
            session={target?.avatar === editor?.avatar ? chat : undefined}
            close={() => (editor = undefined)}
            changed={cardChanged}
            restore={actions.showBackups}
            replace={(card) => (importing = card)}
            convert={(card) => (personas = card)}
        />
    {:catch}
        <button class="primary fixed bottom-4 left-4 z-30" onclick={() => (editor = undefined)}>
            Editor unavailable. Dismiss
        </button>
    {/await}
{:else if !panel && connection.settings && !connection.generating && !busy}
    <RegexConsent
        {connection}
        settings={connection.settings}
        card={regexCard?.avatar === target?.avatar ? regexCard : undefined}
    />
{/if}
<CommandDialog />
<Toaster
    position={toastPosition(power?.toastr_position)}
    mobileOffset={{ top: 'calc(74px + env(safe-area-inset-top))' }}
    theme="dark"
    toastOptions={{ classes: { actionButton: 'min-h-11 min-w-11' } }}
/>
