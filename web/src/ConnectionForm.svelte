<script lang="ts">
    import ArrowLeft from '@lucide/svelte/icons/arrow-left';
    import ArrowRight from '@lucide/svelte/icons/arrow-right';
    import Check from '@lucide/svelte/icons/check';
    import ChevronDown from '@lucide/svelte/icons/chevron-down';
    import ChevronRight from '@lucide/svelte/icons/chevron-right';
    import Plug from '@lucide/svelte/icons/plug';
    import RefreshCw from '@lucide/svelte/icons/refresh-cw';
    import Save from '@lucide/svelte/icons/save';
    import { tick, untrack } from 'svelte';
    import { default_settings, proxySupportedSources, textCompletionModels } from '#shared/generation-parameters.js';
    import { OPENROUTER_WEBSITE } from '#shared/chat-completion-models.js';
    import { temperatureMaximum } from '#shared/model-limits.js';
    import type { Connection } from './connection.svelte.ts';
    import { writingControls } from './writing-options.ts';
    import type { PresetKind } from './writing-presets.ts';
    import WritingGroup from './WritingGroup.svelte';
    import WritingOptions from './WritingOptions.svelte';
    import ReplyFormatting from './ReplyFormatting.svelte';
    import PresetManager from './PresetManager.svelte';
    import PromptManager from './PromptManager.svelte';
    import { keyName, providers, utilityNames } from './providers.ts';
    import { canCheck } from './provider-status.ts';
    import { authorizeOpenRouter } from './openrouter.ts';
    import { hasUnsavedChats } from './chat-session.svelte.ts';
    import ConnectionProfiles from './ConnectionProfiles.svelte';
    import { readProfiles } from './connection-profiles.ts';
    import ProviderKeys from './ProviderKeys.svelte';
    import ProviderPicker from './ProviderPicker.svelte';
    import ProviderSetup from './ProviderSetup.svelte';
    import ProviderRouting from './ProviderRouting.svelte';
    import ProviderBilling from './ProviderBilling.svelte';
    import RequestOptions from './RequestOptions.svelte';
    import ProxySettings from './ProxySettings.svelte';

    type Manager = PresetKind | 'prompts' | 'profiles';

    let {
        connection,
        handoff,
        avatar,
        next,
    }: { avatar?: string; connection: Connection; handoff: (event: MouseEvent) => void; next?: () => void } = $props();
    let editing = $state<boolean>();
    let manager = $state<Manager | undefined>(untrack(() => (connection.promptDraft ? 'prompts' : undefined)));
    let promptsButton = $state<HTMLButtonElement>();
    let utility = $state<keyof typeof utilityNames>('wi_format');
    let advanced = $state(false);
    let managing = $state(false);
    let redirecting = $state(false);
    let picker = $state<'provider' | 'model'>();
    const profiles = $derived(readProfiles(connection.settings));
    const selected = $derived(profiles?.profiles.find((item) => item.id === profiles.selectedProfile));
    const draft = $derived(connection.draft);
    const source = $derived(draft.source);
    const options = $derived(draft.options);
    const key = $derived(keyName(draft));
    const activeKey = $derived(connection.keys?.[key]?.find((entry) => entry.active));
    const account = $derived(key === 'vertexai_service_account_json');
    const keyLabel = $derived.by(() => {
        if (activeKey) return activeKey.label || 'Saved ' + (account ? 'account' : 'key');
        if (account) return 'Add account';
        return source === 'custom' || (proxy && draft.proxy.url) ? 'Add key (optional)' : 'Add key';
    });
    const name = $derived(providers[source]);
    const proxy = $derived(proxySupportedSources.includes(source));
    const model = $derived(
        draft.model === OPENROUTER_WEBSITE
            ? 'Website setting'
            : draft.model || (source === 'azure_openai' ? options.azure_deployment_name : ''),
    );
    const changed = $derived(connection.source !== source);
    const writing = $derived(
        editing === false ||
            (connection.active &&
                !connection.modelProblem &&
                !(editing ?? (!!connection.notice || (connection.dirty && !connection.writingChanged)))),
    );
    const controls = $derived(writingControls(draft, connection.models));
    const maxTemp = $derived(temperatureMaximum(source, draft.model, connection.models ?? []));
    const busy = $derived(redirecting || !!connection.pending || !!connection.checking || connection.savingKey);

    const ready = $derived(!connection.stale && !busy && !changed && !connection.dirty && connection.active);

    function manage(kind: Manager) {
        if (connection.dirty) {
            const action =
                kind === 'prompts'
                    ? 'opening Prompt Manager'
                    : kind === 'profiles'
                      ? 'managing profiles'
                      : 'managing presets';
            connection.error = 'Save or discard changes before ' + action + '.';
            return;
        }
        connection.error = connection.saved = '';
        manager = kind;
    }

    async function closePrompts() {
        manager = undefined;
        editing = false;
        advanced = true;
        await tick();
        promptsButton?.focus();
    }

    async function signIn() {
        connection.error = '';
        if (connection.composing) {
            connection.error = 'Send or clear your draft before leaving for OpenRouter.';
            return;
        }
        if (activeKey && !confirm('Create a new OpenRouter key? Your existing keys will stay saved.')) return;
        if (hasUnsavedChats()) {
            connection.error = 'Finish saving your chat before signing in.';
            return;
        }
        redirecting = true;
        try {
            await authorizeOpenRouter();
        } catch {
            connection.error = 'Could not open OpenRouter. Try again or add an API key.';
        } finally {
            redirecting = false;
        }
    }

    function check(test = false) {
        editing = true;
        void connection.check(test);
    }
</script>

{#snippet choice(label: string, value: string, show: () => void)}
    <button
        type="button"
        class="flex min-h-14 w-full items-center gap-2 rounded-xl border border-edge px-3 py-2 text-left hover:bg-ink/5"
        onclick={show}
    >
        <span class="min-w-0 grow">
            <span class="block text-[13px] text-soft">{label}</span>
            <span class="block font-medium wrap-anywhere">{value}</span>
        </span>
        <ChevronRight class="shrink-0 text-soft" size={17} />
    </button>
{/snippet}

{#if connection.loading}
    <p role="status" class="text-soft">Loading settings…</p>
{:else if !connection.ready}
    <p role="alert">{connection.error}</p>
    <button class="primary mt-4" onclick={() => connection.load()}>Try again</button>
{:else if manager === 'prompts'}
    {#key connection.presetName}<PromptManager {connection} close={closePrompts} />{/key}
{:else if manager === 'profiles'}
    <ConnectionProfiles
        {connection}
        {profiles}
        {avatar}
        close={() => {
            manager = undefined;
            editing = true;
        }}
    />
{:else if managing && key}
    <ProviderKeys {connection} {name} {key} close={() => (managing = false)} />
{:else if manager}
    <PresetManager
        {connection}
        kind={manager}
        close={() => {
            manager = undefined;
            editing = undefined;
        }}
    />
{:else if picker}
    <ProviderPicker {connection} kind={picker} close={() => (picker = undefined)} />
{:else}
    <form
        oninput={() => {
            // Saving the first key can enable Writing. Keep the setup fields and result in view.
            if (!writing) editing = true;
        }}
        onsubmit={async (event) => {
            event.preventDefault();
            if (busy || (!connection.dirty && (writing || !changed) && !connection.migrated)) return;
            if (!writing) editing = true;
            if ((await connection.save(writing)) && connection.active && !connection.modelProblem) next?.();
        }}
        novalidate
    >
        <fieldset class="min-w-0 space-y-3 pb-3 disabled:opacity-70" disabled={busy}>
            {#if writing}
                <h3 class="pt-1 font-semibold">Writing</h3>
                {@render choice('Connection', name + ' · ' + (model || 'Server default'), () => (editing = true))}
                {@render choice('Writing preset', connection.presetName || 'Custom', () => manage('openai'))}
                <label class="flex min-h-11 items-center gap-2">
                    <span class="grow">Reply limit <span class="block text-xs text-soft">Tokens</span></span>
                    <input
                        type="number"
                        class="field mt-0 w-28"
                        min="1"
                        max="128000"
                        step="1"
                        bind:value={draft.limit}
                    />
                </label>
                {#if controls.temperature}
                    <label class="block">
                        <span class="flex items-center justify-between gap-2">
                            Creativity<span class="text-accent tabular-nums">
                                {Math.min(maxTemp, draft.temperature)}
                            </span>
                        </span>
                        <input
                            type="range"
                            class="h-9 w-full accent-accent"
                            min="0"
                            max={maxTemp}
                            step="0.01"
                            value={Math.min(maxTemp, draft.temperature)}
                            oninput={(event) => (draft.temperature = event.currentTarget.valueAsNumber)}
                        />
                    </label>
                {/if}
                {#if controls.stream}
                    <label class="flex min-h-11 items-center gap-2">
                        <input type="checkbox" class="accent-accent" bind:checked={draft.stream} />Show replies as they
                        arrive
                    </label>
                {/if}
                <details class="group rounded-xl border border-edge" bind:open={advanced}>
                    <summary class="flex min-h-11 cursor-pointer items-center justify-between px-3 font-medium">
                        Advanced <ChevronDown size={16} class="group-open:rotate-180" />
                    </summary>
                    <div class="text-sm">
                        <button
                            type="button"
                            class="flex min-h-14 w-full items-center gap-2 border-t border-edge px-3 py-2 text-left hover:bg-ink/5"
                            aria-label="Prompt Manager"
                            bind:this={promptsButton}
                            onclick={() => manage('prompts')}
                        >
                            <span class="min-w-0 grow">
                                <span class="block font-medium">Prompt Manager</span>
                                <span class="block text-[13px] text-soft">Instructions, order and tokens</span>
                            </span>
                            <ChevronRight class="shrink-0 text-soft" size={16} />
                        </button>
                        <WritingOptions {connection} {controls} />
                        <WritingGroup title="Utility prompts" hint="World Info, new chats, Continue">
                            <select
                                aria-label="Utility prompts"
                                class="field mt-0 text-base sm:text-sm"
                                bind:value={utility}
                            >
                                {#each Object.entries(utilityNames) as [id, label] (id)}
                                    <option value={id}>{label}</option>
                                {/each}
                            </select>
                            <textarea
                                class="field h-auto py-2 text-base sm:text-sm"
                                aria-label={utilityNames[utility] + ' prompt'}
                                rows="4"
                                bind:value={draft.utility[utility]}
                            ></textarea>
                            <button
                                type="button"
                                class="chat-option text-accent"
                                disabled={draft.utility[utility] === default_settings[utility]}
                                onclick={() => (draft.utility[utility] = default_settings[utility])}
                            >
                                Reset this prompt
                            </button>
                        </WritingGroup>
                        <ReplyFormatting {connection} openTemplates={() => manage('reasoning')} />
                    </div>
                </details>
                <p class="border-t border-edge pt-3 text-[13px] text-soft">
                    Writing changes apply across chats. The saved preset stays as it is.
                </p>
            {:else}
                {#if connection.active && !connection.modelProblem}
                    <button
                        class="chat-option text-soft"
                        type="button"
                        onclick={() => (editing = false)}
                        disabled={connection.dirty}
                    >
                        <ArrowLeft size={16} /> Writing
                    </button>
                {:else}
                    <div class="flex items-center justify-between">
                        <h3 class="font-semibold">Connect AI</h3>
                        <button
                            class="chat-option w-auto text-soft"
                            type="button"
                            disabled={connection.dirty}
                            onclick={() => (editing = false)}
                        >
                            Writing <ChevronRight size={16} />
                        </button>
                    </div>
                {/if}
                {#if connection.retired}
                    <p role="status" class="border-l-2 border-accent pl-3 text-sm">
                        CometAPI was removed. Its saved keys and models stay separate.
                    </p>
                {/if}
                {@render choice(
                    'Provider',
                    source === 'custom' ? 'Custom (OpenAI-compatible)' : name,
                    () => (picker = 'provider'),
                )}
                <ProviderSetup {connection} />
                {#if source === 'custom'}
                    <label class="block font-medium">
                        Base URL
                        <input
                            class="field"
                            type="url"
                            required
                            autocomplete="off"
                            spellcheck="false"
                            placeholder="http://localhost:1234/v1"
                            bind:value={draft.url}
                            aria-describedby="endpoint-help"
                        />
                    </label>
                    <p id="endpoint-help" class="text-[13px] text-soft">
                        The app adds <code>/chat/completions</code> automatically.
                    </p>
                    <label class="block font-medium">
                        Model ID <span class="font-normal text-soft">(optional)</span>
                        <input
                            class="field"
                            autocomplete="off"
                            spellcheck="false"
                            autocapitalize="off"
                            placeholder="Server default"
                            bind:value={draft.model}
                        />
                    </label>
                    {#if connection.choices.choices.length}
                        <button type="button" class="chat-option text-accent" onclick={() => (picker = 'model')}>
                            Browse models <ChevronRight size={16} />
                        </button>
                    {/if}
                    <p class="text-[13px] text-soft">
                        Any saved Custom key and extra parameters will apply to this server.
                    </p>
                {:else if source !== 'azure_openai'}
                    {#if connection.choices.choices.length}
                        {@render choice('Model', model || 'Choose a model', () => (picker = 'model'))}
                    {:else}
                        <p class="text-sm text-soft">Check the saved connection to get available models.</p>
                    {/if}
                {/if}
                {#if key}
                    {@render choice(account ? 'Service accounts' : 'API keys', keyLabel, () => {
                        editing = true;
                        managing = true;
                    })}
                {:else}
                    <p class="text-[13px] text-soft">No key needed.</p>
                {/if}
                {#if source === 'openrouter'}
                    {#if connection.dirty || changed}
                        <p class="text-sm text-soft">Save or discard changes before signing in with OpenRouter.</p>
                    {:else}
                        <button
                            type="button"
                            class="chat-option justify-center text-accent"
                            disabled={connection.generating || connection.stale}
                            onclick={signIn}
                        >
                            {redirecting ? 'Opening OpenRouter…' : 'Sign in with OpenRouter'}
                        </button>
                    {/if}
                {/if}
                {@render choice('Profiles', selected?.name || 'Save or switch', () => manage('profiles'))}
                {#if proxy && draft.proxy.url}
                    <p class="text-[13px] wrap-anywhere text-soft">Proxy · {draft.proxy.url}</p>
                {/if}
                <details
                    class="group rounded-xl border border-edge"
                    open={proxy && (connection.problem.includes('proxy') || connection.error.includes('proxy'))}
                >
                    <summary class="flex min-h-11 cursor-pointer items-center justify-between px-3 font-medium">
                        Advanced <ChevronDown size={16} class="group-open:rotate-180" />
                    </summary>
                    <div class="space-y-3 border-t border-edge p-3 text-sm">
                        {#if canCheck(source) && source !== 'azure_openai'}
                            <label class="flex min-h-10 items-center gap-2">
                                <input type="checkbox" bind:checked={draft.auto} />Check on startup
                            </label>
                        {/if}
                        {#if source === 'openai'}
                            <label class="flex min-h-10 items-center gap-2">
                                <input
                                    type="checkbox"
                                    checked={draft.external}
                                    onchange={(event) => {
                                        draft.external = event.currentTarget.checked;
                                        draft.model = connection.choices.id;
                                    }}
                                />Show external models
                            </label>
                            {#if !textCompletionModels.includes(draft.model)}
                                <label class="block">
                                    Reply limit parameter
                                    <select class="field" bind:value={options.openai_token_limit_parameter}>
                                        <option value="auto">Automatic</option>
                                        <option value="max_tokens">max_tokens</option>
                                        <option value="max_completion_tokens">max_completion_tokens</option>
                                    </select>
                                </label>
                            {/if}
                            <label class="flex min-h-10 items-center gap-2">
                                <input type="checkbox" bind:checked={options.bypass_status_check} />Continue if the
                                model list is unavailable
                            </label>
                        {:else if source === 'openrouter' || source === 'nanogpt'}
                            <ProviderRouting {connection} />
                        {/if}
                        {#if proxy}<ProxySettings {connection} />{/if}
                        <RequestOptions {connection} />
                        {#key source}<ProviderBilling {source} />{/key}
                    </div>
                </details>
                {#if changed || connection.dirty}
                    <p class="text-[13px] text-soft">Saving changes the connection on both pages.</p>
                {/if}
            {/if}
        </fieldset>
        {#if connection.migrated}
            <p class="mb-3 text-[13px] text-soft">Saving will update older settings, as in the current interface.</p>
        {/if}
        <div class={writing && advanced && connection.dirty ? 'sticky bottom-0 z-10 rounded-xl bg-glass' : ''}>
            {#if connection.error}<p role="alert" class="mb-3 text-accent">{connection.error}</p>{/if}
            {#if connection.stale}
                <p role="alert">Settings changed in another tab. Copy any edits you want to keep before reloading.</p>
                <button type="button" class="primary mt-3 w-full" onclick={() => connection.load()}>
                    Reload settings
                </button>
            {:else if connection.checking}
                <button class="chat-option justify-center" type="button" onclick={() => connection.cancel()}>
                    {connection.testing ? 'Cancel test' : 'Cancel check'}
                </button>
            {:else if connection.dirty || (!writing && changed) || connection.migrated}
                <button class="primary w-full" type="submit" disabled={busy}>
                    <Save size={17} />
                    {connection.pending
                        ? 'Saving…'
                        : next
                          ? 'Save and continue'
                          : !writing && changed
                            ? 'Save and use ' + name
                            : 'Save changes'}
                </button>
                {#if connection.dirty}
                    <button
                        class="chat-option justify-center text-soft"
                        type="button"
                        disabled={busy}
                        onclick={() => connection.reset()}
                    >
                        Discard changes
                    </button>
                {/if}
            {/if}
        </div>
        {#if next && ready && !connection.modelProblem}
            <button type="button" class="primary mt-3 w-full" onclick={next}>
                Choose a character <ArrowRight size={17} />
            </button>
        {/if}
        {#if !writing && ready}
            <div class="mt-2 flex flex-wrap gap-2">
                {#if canCheck(source)}
                    <button type="button" class="primary grow" onclick={() => check()}>
                        <RefreshCw size={16} />{connection.data ? 'Refresh models' : 'Check connection'}
                    </button>
                {/if}
                <button
                    type="button"
                    class="chat-option w-auto grow justify-center border border-edge"
                    disabled={connection.generating || !!connection.modelProblem}
                    onclick={() => check(true)}
                >
                    <Plug size={16} />Send test
                </button>
            </div>
            <p class="mt-2 text-[13px] text-soft">
                A test sends “Hi” and may cost tokens.{source === 'azure_openai'
                    ? ' Checking Azure also uses tokens.'
                    : ''}
            </p>
        {:else if !writing && !changed && !connection.dirty && connection.problem}
            <p class="text-sm text-soft">{connection.problem}</p>
        {/if}
        {#if !connection.dirty && connection.modelProblem}
            <p role="status" class="my-2 text-sm">{connection.modelProblem}</p>
        {/if}
        {#if connection.checkError}
            <p role="status" class="my-2 text-sm text-accent">{connection.checkError}</p>
        {:else if connection.status}
            <p role="status" class="my-2 text-sm">{connection.status}</p>
        {:else if connection.saved && !connection.dirty}
            <p role="status" class="mt-3 flex items-center justify-center gap-1.5">
                <Check size={17} class="text-accent" />
                {connection.saved === 'writing' ? 'Writing settings saved' : name + ' connection saved'}
            </p>
        {/if}
        <a
            href="/"
            onclick={handoff}
            class="mt-2 flex min-h-11 items-center justify-center gap-2 text-sm text-soft hover:text-ink"
        >
            Open current interface <ArrowRight size={17} />
        </a>
    </form>
{/if}
