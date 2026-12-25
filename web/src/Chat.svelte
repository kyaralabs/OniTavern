<script lang="ts">
    import CornerLeftUp from '@lucide/svelte/icons/corner-left-up';
    import ArrowRight from '@lucide/svelte/icons/arrow-right';
    import ChevronLeft from '@lucide/svelte/icons/chevron-left';
    import ChevronRight from '@lucide/svelte/icons/chevron-right';
    import Plus from '@lucide/svelte/icons/plus';
    import SendHorizontal from '@lucide/svelte/icons/send-horizontal';
    import Square from '@lucide/svelte/icons/square';
    import Pause from '@lucide/svelte/icons/pause';
    import Play from '@lucide/svelte/icons/play';
    import { Dialog } from 'bits-ui';
    import { toast } from 'svelte-sonner';
    import type { CommandOutput } from './commands.ts';
    import CommandText from './CommandText.svelte';
    import { commandMessage } from './markdown.ts';
    import { getAbortSignal, onMount } from 'svelte';
    import { on } from 'svelte/events';
    import { vectorsEnabled, vectorSettings } from './vector-settings.ts';
    import { shouldSendOnEnter } from './built-ins.ts';
    import type { ChatSession } from './chat-session.svelte.ts';
    import { editedGroups, ownerName, type Target } from './chat.ts';
    import { editedCards, getCharacter, type Character } from './characters.ts';
    import type { DisplayRegex } from './regex-display.ts';
    import { regexEnabled } from './regex-script.ts';
    import { fields } from './fields.ts';
    import type { Connection } from './connection.svelte.ts';
    import { chatRow } from '../../shared/contracts/responses.ts';
    import type { PreparedChat } from './generation.ts';
    import type { GenerationType } from './solo-prompt.ts';
    import { swipeIndex, syncSwipe } from './swipes.ts';
    import AttachmentPicker from './AttachmentPicker.svelte';
    import AttachmentChips from './AttachmentChips.svelte';
    import QuickReplyBar from './QuickReplyBar.svelte';
    import { hasTools } from './tool-commands.ts';
    import { supportsTools } from './tool-calling.ts';
    import { turnTriggers } from './quick-events.ts';
    import ReplyActions from './ReplyActions.svelte';
    import MessageList from './MessageList.svelte';

    let {
        chat,
        target,
        connection,
        handoff,
        retry,
        openAI,
        shell,
        onRegexCard,
        openQuickReplies,
    }: {
        chat: ChatSession;
        target: Target;
        connection: Connection;
        handoff: (event: MouseEvent) => void;
        retry: () => void;
        openAI: () => void;
        shell: import('./command-host.ts').CommandShell;
        openQuickReplies: () => void;
        onRegexCard?: (card: Character) => void;
    } = $props();
    const parent = $derived(typeof chat.metadata?.main_chat === 'string' ? chat.metadata.main_chat : '');
    let list: MessageList;
    let picker = $state<AttachmentPicker>();
    let popup = $state.raw<{ text: string; html: boolean; close: () => void }>();
    let paused = $state(false);
    const command = $derived(chat.draft.trimStart().startsWith('/'));
    const hasDraft = $derived(!!chat.draft.trim() || !!chat.files.length);
    const imagesOff = $derived((connection.settings?.oai_settings ?? connection.settings)?.media_inlining === false);
    const compact = $derived(connection.settings?.power_user?.compact_input_area !== false);
    const last = $derived(chatRow.safeParse(chat.visible.at(-1)).data);
    const count = $derived(Array.isArray(last?.swipes) ? last.swipes.length : 0);
    const current = $derived(last ? swipeIndex(last) : 0);
    $effect(() => {
        connection.composing = hasDraft;
        connection.generating = !!chat.controller;
        return () => {
            connection.composing = false;
            connection.generating = false;
        };
    });
    // Only index committed message changes. Loading a chat or saving settings alone must not send text.
    let indexed: unknown[] | undefined;
    $effect(() => {
        const saved = connection.settings;
        const { metadata, messages } = chat;
        if (
            !saved ||
            !metadata ||
            !(target.avatar || target.group) ||
            !vectorsEnabled(saved) ||
            !vectorSettings(saved).enabled_chats
        ) {
            indexed = undefined;
            return;
        }
        if (chat.pending || chat.saveError || connection.stale) return;
        const rows = messages.flatMap((row) => [row.mes, row.is_system]);
        if (!indexed) {
            indexed = rows;
            return;
        }
        if (indexed.length === rows.length && rows.every((value, i) => value === indexed?.[i])) return;
        const signal = getAbortSignal();
        const timer = setTimeout(async () => {
            try {
                const { syncChat } = await import('./vectors.ts');
                await syncChat(saved, metadata, messages, target, connection, signal);
                if (!signal.aborted) indexed = rows;
            } catch {
                if (!signal.aborted) toast.warning('Could not update the chat vector index.');
            }
        }, 1000);
        return () => clearTimeout(timer);
    });
    const blocked = $derived(
        connection.testing ||
            connection.inspecting ||
            connection.savingKey ||
            !!chat.pending ||
            !!chat.saveError ||
            chat.checkingFiles,
    );
    const swipeable = $derived(
        chat.metadata &&
            last &&
            !last.is_user &&
            !last.extra?.isSmallSys &&
            last.extra?.swipeable !== false &&
            connection.settings?.swipes !== false,
    );
    const browse = $derived(swipeable && count > 1 && !blocked);
    const canAdd = $derived(
        swipeable &&
            !last?.is_system &&
            (chat.visible.length > 1 || chat.metadata?.tainted) &&
            !['none', 'loop', 'pristine_greeting'].includes(String(last?.extra?.overswipe_behavior)),
    );
    const canContinue = $derived(!last?.is_system && (!!chat.draft.trim() || (!!last && !chat.files.length)));
    const sendOnEnter = $derived(shouldSendOnEnter(connection.settings?.power_user?.send_on_enter));

    function step(direction: number) {
        if (browse) chat.switchSwipe((current + count + direction) % count);
    }

    function shortcut(event: KeyboardEvent, form: HTMLFormElement, prepared: PreparedChat | string) {
        const { key, ctrlKey, shiftKey, altKey } = event;
        if (key !== 'Enter' && !key.startsWith('Arrow')) return;
        if (event.defaultPrevented || event.isComposing || event.metaKey || form.closest('[inert]')) return;
        if (event.target !== document.body && !(event.target instanceof Node && form.contains(event.target))) return;
        const composer = event.target instanceof HTMLTextAreaElement;
        if (document.querySelector('[role=dialog]:not(.drawer), [role=alertdialog], [role=menu]')) return;
        if (ctrlKey && shiftKey && !altKey && (key === 'ArrowDown' || key === 'ArrowUp')) {
            event.preventDefault();
            const index = chat.metadata?.lastInContextMessageId;
            if (key === 'ArrowDown') list.latest();
            else if (typeof index === 'number' && chat.visible[index]) void list.reveal(0, false, index);
            else toast.warning('Send a message first to see where context starts.');
            return;
        }
        if (shiftKey) return;
        const draft = !!chat.draft || !!chat.files.length;
        if (key === 'Enter' && (composer || ctrlKey || altKey)) {
            const send = !altKey && (!ctrlKey || draft);
            if (send && !sendOnEnter) return;
            event.preventDefault();
            if (event.repeat || blocked) return;
            if (send) form.requestSubmit();
            else if (typeof prepared !== 'string') {
                if (altKey) {
                    if (canContinue) generate(prepared, 'continue');
                } else if (
                    replace &&
                    (fields(connection.settings?.accountStorage).RegenerateWithCtrlEnter === 'true' ||
                        confirm(replace + '?'))
                ) {
                    generate(prepared, 'regenerate');
                }
            }
            return;
        }
        if (draft || altKey || blocked) return;
        if (key === 'ArrowUp' && composer) {
            event.preventDefault();
            if (!event.repeat) void list.editLast(ctrlKey);
        }
        if (!ctrlKey && swipeable && (key === 'ArrowLeft' || key === 'ArrowRight')) {
            event.preventDefault();
            const right = key === 'ArrowRight';
            const edge = right ? current >= count - 1 : current === 0;
            if (event.repeat && edge) return;
            if (right && edge && canAdd && typeof prepared !== 'string') generate(prepared, 'swipe');
            else if (!(right && edge && last?.extra?.overswipe_behavior === 'none')) step(right ? 1 : -1);
        }
    }

    const continueOnSend = $derived(
        !chat.draft &&
            !chat.files.length &&
            !!last &&
            !last.is_user &&
            !last.is_system &&
            !!connection.settings?.power_user?.continue_on_send,
    );
    const replace = $derived.by(() => {
        if (last?.is_system) return;
        if (!last || last.is_user) return 'Get a reply';
        if (target.group) return 'Replace the last round of replies';
        return count > 1 ? 'Replace the reply and all swipes' : 'Replace the last reply';
    });

    const showOutput: CommandOutput = async (target, text, html) => {
        if (target === 'toast') {
            toast.info(CommandText, { componentProps: { text, html } });
        } else if (target === 'chat') {
            const row = syncSwipe({
                name: 'SillyTavern System',
                force_avatar: 'img/five.png',
                is_user: false,
                is_system: true,
                extra: { swipeable: false, type: 'generic' },
                mes: commandMessage(text, html),
                send_date: new Date().toISOString(),
            });
            chat.messages.push(row);
            chat.visible.push(row);
        } else {
            const signal = chat.controller!.signal;
            await new Promise<void>((resolve) => {
                const close = () => {
                    signal.removeEventListener('abort', close);
                    popup = undefined;
                    resolve();
                };
                popup = { text, html, close };
                signal.addEventListener('abort', close, { once: true });
            });
        }
    };

    function generate(prepared: PreparedChat | string, type: GenerationType, forced?: string) {
        if (blocked) return;
        connection.checkError = '';
        list.latest();
        if (command && (type === 'normal' || type === 'continue' || type === 'impersonate')) {
            paused = false;
            chat.runCommand(connection, shell);
        } else if (typeof prepared !== 'string') {
            if (turnTriggers(connection, chat) || (hasTools() && supportsTools(prepared.first)))
                chat.runCommand(connection, shell, { type, forced });
            else chat.generate(prepared, type, forced);
        }
    }

    const connectionIssue = $derived.by(() => {
        if (connection.stale) return 'Settings changed in another tab. Reload settings in AI.';
        if (!connection.ready) return 'Could not load settings. Open AI to retry.';
        if (connection.promptDraft) return 'Save or discard prompt changes in AI to send messages.';
        if (connection.dirty) return 'Save your connection in AI to send messages.';
        if (!connection.active) return connection.problem || 'Set up a connection in AI to send messages.';
        return connection.modelProblem;
    });

    function trackDefinitions() {
        if (target.group) {
            editedGroups.get(target.group);
            // An edited card may supply definitions even when its speaker is muted.
            editedCards.values();
        } else if (target.avatar) editedCards.get(target.avatar);
    }

    $effect(() => {
        const { metadata, messages, draft } = chat;
        if (!metadata || chat.unsupportedMessages || chat.pending || connection.testing) return;
        trackDefinitions();
        const { worldNames, models } = connection;
        const active = getAbortSignal();
        connection.inspectPrompt = async (settings, signal) => {
            const { inspectPrompt } = await import('./prompt-inspection.ts');
            const combined = AbortSignal.any([signal, active]);
            combined.throwIfAborted();
            return inspectPrompt(target, settings, metadata, messages, draft, worldNames, models, combined);
        };
        return () => {
            connection.inspectPrompt = undefined;
        };
    });

    const available = $derived.by(() => {
        const { avatar, file } = target;
        const { metadata, messages } = chat;
        if (!metadata) return 'This chat is read-only here.';
        if (chat.unsupportedMessages) return 'Use the current interface for chats with audio or video.';
        if (connection.loading) return 'Loading settings…';
        if (connection.pending) return 'Saving settings…';
        const settings = connection.settings;
        if (!settings || connectionIssue) return connectionIssue;
        const { models, worldNames } = connection;
        trackDefinitions();
        const signal = getAbortSignal();
        return import('./generation.ts')
            .then(({ prepareChat }) =>
                prepareChat(avatar ?? '', settings, metadata, messages, signal, file, worldNames, chat, models),
            )
            .catch((error: unknown) => (error instanceof Error ? error.message : 'This chat is read-only here.'));
    });

    // Reuse the prepared card. Reading a chat and its display scripts also
    // works without a connection, when there is no prepared reply.
    let regex = $state.raw<DisplayRegex>();
    $effect(() => {
        const { avatar } = target;
        if (connection.loading || connection.pending) return;
        const { settings, models } = connection;
        trackDefinitions();
        const signal = getAbortSignal();
        void Promise.resolve(available)
            .then(async (result) => {
                if (signal.aborted) return;
                const prepared = typeof result === 'string' ? undefined : result;
                const card = avatar
                    ? (prepared?.first.card ?? (await getCharacter(avatar, signal).catch(() => undefined)))
                    : undefined;
                if (signal.aborted) return;
                if (card) onRegexCard?.(card);
                const scripts = [
                    fields(settings?.extension_settings).regex,
                    fields((settings?.oai_settings ?? settings)?.extensions).regex_scripts,
                    card?.data.extensions?.regex_scripts,
                    ...(prepared?.members ?? []).map((member) => member.data.extensions?.regex_scripts),
                ];
                if (
                    !settings ||
                    !regexEnabled(settings) ||
                    !scripts.some((s) => Array.isArray(s) && s.some((entry) => fields(entry).markdownOnly))
                ) {
                    regex = undefined;
                    return;
                }
                const { displayRegex } = await import('./regex-display.ts');
                if (signal.aborted) return;
                const next = await displayRegex(chat, settings, models, prepared, card, signal);
                if (!signal.aborted) regex = next;
            })
            .catch(() => {
                // A missing card or malformed script must not make the chat unreadable.
                if (!signal.aborted) regex = undefined;
            });
    });

    onMount(() => {
        chat.view = {
            target,
            shell,
            connection,
            output: showOutput,
            displayed: list.firstDisplayed,
            reasoningVisibility: list.reasoningVisibility,
            reveal: list.reveal,
        };
        if (chat.mounted) chat.mounted();
        else void shell.opened(chat);
        return () => {
            chat.view = undefined;
            chat.controller?.abort();
            chat.backgroundSummary?.abort();
        };
    });
</script>

<svelte:window
    onkeydown={(event) => {
        // Dialogs, menus and drawers consume Escape on the document before it reaches the window.
        if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing && !event.repeat)
            chat.controller?.abort();
    }}
/>

{#if parent}
    <button
        class="flex min-h-11 items-center gap-2 border-b border-edge px-4 text-sm text-soft hover:text-accent"
        disabled={blocked}
        aria-label="Back to parent"
        title={parent}
        onclick={() => chat.openLinked(target.avatar ?? '', parent)}
    >
        <CornerLeftUp size={16} /><span class="shrink-0">Back to parent</span>
        <span class="truncate font-medium text-ink">{parent}</span>
    </button>
{/if}

<MessageList
    bind:this={list}
    {chat}
    {target}
    {connection}
    {regex}
    swipe={browse && connection.settings?.power_user?.gestures !== false ? step : undefined}
>
    {#if swipeable && last}
        {#await available then prepared}
            {const add = $derived(canAdd && typeof prepared !== 'string')}
            {#if count > 1 || add}
                <div
                    class="flex items-center justify-end gap-1 bg-(--SmartThemeBotMesBlurTintColor) px-3 pb-2 text-[13px] text-soft sm:px-5"
                >
                    {#if count > 1}
                        <button
                            class="drawer-action"
                            disabled={blocked}
                            aria-label="Previous swipe"
                            title="Previous swipe"
                            onclick={() => step(-1)}
                        >
                            <ChevronLeft size={17} />
                        </button>
                        <span class="swipes-counter tabular-nums" aria-live="polite">{current + 1} / {count}</span>
                        <button
                            class="drawer-action"
                            disabled={blocked}
                            aria-label="Next swipe"
                            title="Next swipe"
                            onclick={() => step(1)}
                        >
                            <ChevronRight size={17} />
                        </button>
                    {/if}
                    {#if add}
                        <button
                            class="flex min-h-11 items-center gap-1 rounded-lg px-2 hover:bg-ink/8 hover:text-ink sm:min-h-8"
                            disabled={blocked}
                            onclick={() => generate(prepared, 'swipe')}
                        >
                            <Plus size={15} /> New swipe
                        </button>
                    {/if}
                </div>
            {/if}
        {/await}
    {/if}
</MessageList>

<footer class="max-h-[55dvh] shrink-0 overflow-y-auto border-t border-edge bg-glass px-2.5 py-2 text-[13px] sm:px-3.5">
    {#if chat.error}
        <p role="alert" class="pt-2 wrap-anywhere text-accent">{chat.error}</p>
    {/if}
    {#if chat.saveError}
        <div class="flex items-center gap-2 pt-2">
            <p role="alert" class="grow wrap-anywhere">{chat.saveError}</p>
            {#if chat.globalConflict}
                <button type="button" class="primary shrink-0" onclick={() => chat.keepNewerGlobals()}>
                    Keep newer values
                </button>
            {:else}
                <button type="button" class="primary shrink-0" onclick={() => chat.retrySave()}>Retry save</button>
            {/if}
        </div>
    {/if}
    {#await available}
        <p class="flex min-h-11 items-center px-1 text-soft" role="status">Preparing chat…</p>
    {:then prepared}
        {const commandsOnly = $derived(
            typeof prepared === 'string' &&
                connection.ready &&
                !connection.loading &&
                !connection.pending &&
                !connection.stale &&
                !!chat.metadata &&
                !chat.unsupportedMessages,
        )}
        {#if chat.summarizing}
            <span class="sr-only" role="status">Updating summary…</span>
        {:else if chat.script}
            <span class="sr-only" role="status">{paused ? 'Script paused' : 'Running script…'}</span>
        {:else if chat.controller || chat.checkingFiles || chat.pending}
            <p class="px-1 pb-1 text-soft" role="status">
                {chat.speaker
                    ? 'Generating as ' + chat.speaker + '…'
                    : chat.controller
                      ? 'Generating…'
                      : chat.checkingFiles
                        ? 'Checking files…'
                        : 'Saving…'}
            </p>
        {:else if chat.needsPersona}
            {const reload = $derived(connection.stale || !connection.ready)}
            <div class="flex flex-wrap items-center justify-between gap-2">
                <p role="alert">
                    {connection.stale
                        ? 'Settings changed in another tab. Copy any edits before reloading.'
                        : 'Could not load the persona for this chat.'}
                </p>
                <button
                    class="primary"
                    disabled={!!connection.loading || !!connection.pending}
                    onclick={() => {
                        if (reload) void connection.load();
                        retry();
                    }}
                >
                    {reload ? 'Reload settings and retry' : 'Retry persona'}
                </button>
            </div>
        {:else if prepared === connectionIssue || (typeof prepared !== 'string' && connection.notice)}
            <button
                type="button"
                class="flex min-h-11 w-full items-center justify-between gap-2 px-1 text-left text-accent"
                onclick={openAI}
            >
                {connectionIssue || connection.notice}
                <ChevronRight class="shrink-0" size={16} />
            </button>
        {:else if connection.loading || connection.pending}
            <p class="px-1 text-soft" role="status">{connection.loading ? 'Loading settings…' : 'Saving settings…'}</p>
        {:else if typeof prepared === 'string'}
            <div class="flex flex-wrap items-center justify-between gap-x-2 px-1 text-soft">
                <span class="min-w-0 wrap-anywhere" role="status">{prepared}</span>
                <a class="flex min-h-11 shrink-0 items-center gap-1 text-accent" href="/" onclick={handoff}>
                    Open current interface <ArrowRight size={15} />
                </a>
            </div>
        {/if}
        {#if typeof prepared !== 'string' || chat.controller || commandsOnly}
            {#if connection.extensionsEnabled}
                <QuickReplyBar
                    {connection}
                    {chat}
                    {target}
                    disabled={blocked || connection.stale || !!connection.pending}
                    execute={(action) => chat.runCommand(connection, shell, action)}
                />
            {/if}
            <AttachmentChips bind:files={chat.files} disabled={blocked} />
            {#if imagesOff && chat.files.some((file) => file.type.startsWith('image/'))}
                <p class="pb-2 text-soft">Image inlining is off. Images will only appear in the chat.</p>
            {/if}
            <form
                id="send_form"
                {@attach (form) => on(window, 'keydown', (event) => shortcut(event, form, prepared))}
                class={[
                    'flex items-end gap-1 rounded-xl border border-edge bg-ink/4 p-1 text-base focus-within:border-accent/70 sm:p-1.5',
                    compact ? 'compact' : 'max-sm:flex-wrap max-sm:justify-between',
                ]}
                onsubmit={(event) => {
                    event.preventDefault();
                    if (continueOnSend || hasDraft || target.group)
                        generate(prepared, continueOnSend ? 'continue' : 'normal');
                }}
            >
                {#if !commandsOnly}
                    <AttachmentPicker
                        bind:this={picker}
                        bind:error={chat.error}
                        bind:files={chat.files}
                        bind:checking={chat.checkingFiles}
                        disabled={blocked}
                    >
                        {#snippet trigger(attach)}
                            <ReplyActions
                                {attach}
                                openQuickReplies={connection.extensionsEnabled ? openQuickReplies : undefined}
                                disabled={blocked || typeof prepared === 'string'}
                                hasDraft={!!chat.draft || !!chat.files.length}
                                {canContinue}
                                {replace}
                                members={typeof prepared === 'string' ? undefined : prepared.members}
                                generate={(type, avatar) => generate(prepared, type, avatar)}
                            />
                        {/snippet}
                    </AttachmentPicker>
                {/if}
                <textarea
                    id="send_textarea"
                    data-markdown
                    readonly={chat.writingDraft}
                    class={[
                        'max-h-[25dvh] min-h-11 min-w-0 flex-1 resize-none px-2 py-2.5 leading-6 [field-sizing:content] placeholder:text-soft/70 focus-visible:outline-none! sm:min-h-[38px] sm:py-1.75',
                        !compact && 'max-sm:-order-1 max-sm:basis-full',
                    ]}
                    aria-label={commandsOnly ? 'Command' : 'Message'}
                    placeholder={
                        commandsOnly
                            ? 'Type a /command…'
                            : 'Message ' + ownerName(target.avatar, target.group, chat.name) + '…'
                    }
                    rows="1"
                    enterkeyhint={sendOnEnter ? 'send' : 'enter'}
                    bind:value={chat.draft}
                    onpaste={(event) => {
                        if (event.clipboardData?.files.length) {
                            event.preventDefault();
                            void picker?.select(event.clipboardData.files);
                        }
                    }}
                    ondragover={(event) => {
                        if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
                    }}
                    ondrop={(event) => {
                        if (event.dataTransfer?.files.length) {
                            event.preventDefault();
                            void picker?.select(event.dataTransfer.files);
                        }
                    }}
                ></textarea>
                {#if chat.script && !chat.summarizing}
                    <button
                        type="button"
                        class="drawer-action"
                        aria-label={paused ? 'Resume script' : 'Pause script'}
                        title={paused ? 'Resume script' : 'Pause script'}
                        onclick={() => {
                            if (paused) chat.script?.continue();
                            else chat.script?.pause();
                            paused = !paused;
                        }}
                    >
                        {#if paused}<Play size={16} />{:else}<Pause size={16} />{/if}
                    </button>
                {/if}
                {#if chat.controller}
                    <button
                        class="primary size-11 shrink-0 px-0 sm:size-[38px] sm:min-h-0"
                        type="button"
                        aria-label="Stop"
                        title="Stop"
                        onclick={() => chat.controller?.abort()}
                    >
                        <Square size={16} fill="currentColor" />
                    </button>
                {:else}
                    <button
                        class="primary size-11 shrink-0 px-0 disabled:bg-ink/5 disabled:text-soft disabled:opacity-100 sm:size-[38px] sm:min-h-0"
                        type="submit"
                        aria-label={command || commandsOnly ? 'Run command' : continueOnSend ? 'Continue' : 'Send'}
                        title={command || commandsOnly ? 'Run command' : continueOnSend ? 'Continue' : 'Send'}
                        disabled={blocked || (commandsOnly ? !command : !hasDraft && !continueOnSend && !target.group)}
                    >
                        <SendHorizontal size={21} />
                    </button>
                {/if}
            </form>
        {/if}
    {/await}
</footer>

{#if popup}
    <Dialog.Root
        open
        onOpenChange={(open) => {
            if (!open) popup?.close();
        }}
    >
        <Dialog.Portal>
            <Dialog.Overlay class="fixed inset-0 z-10 bg-black/55" />
            <Dialog.Content
                class="fixed top-1/2 left-1/2 z-10 max-h-[85dvh] w-[min(30rem,92vw)] -translate-1/2 overflow-auto rounded-[15px] border border-edge bg-glass p-5 shadow-xl backdrop-blur-md"
            >
                <Dialog.Title class="font-semibold">
                    {popup.text.startsWith('### Script injections:') ? 'Script injections' : 'Variables'}
                </Dialog.Title>
                <div class="my-4 text-sm wrap-anywhere">
                    <CommandText text={popup.text} html={popup.html} />
                </div>
                <div class="flex justify-end">
                    <Dialog.Close class="primary">Done</Dialog.Close>
                </div>
            </Dialog.Content>
        </Dialog.Portal>
    </Dialog.Root>
{/if}
