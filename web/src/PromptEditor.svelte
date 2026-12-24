<script lang="ts">
    import ArrowLeft from '@lucide/svelte/icons/arrow-left';
    import { onMount } from 'svelte';
    import { DEFAULT_ORDER, type PromptDefinition } from '#shared/chat-completion-prompts.js';
    import { defaults } from './prompt-manager.ts';
    import type { PromptInspection } from './prompt-inspection.ts';

    let {
        prompt = $bindable(),
        inspection,
        finish,
    }: {
        prompt: PromptDefinition;
        inspection?: PromptInspection;
        finish: (save: boolean) => void;
    } = $props();

    const id = $derived(prompt.identifier);
    const original = $derived(defaults.get(id));
    const history = $derived(id === 'chatHistory' || id === 'dialogueExamples');
    const source = $derived(prompt.marker ? original?.name || 'Marker' : '');
    const messages = $derived(inspection?.messages[id]);
    const inHistory = $derived(prompt.injection_position === 1 && inspection?.counts[id] === undefined);
    const triggers = ['normal', 'continue', 'impersonate', 'swipe', 'regenerate', 'quiet'];
    let back: HTMLButtonElement;
    onMount(() => back.focus());

    function reset() {
        if (!original) return;
        prompt = {
            ...prompt,
            name: original.name,
            role: original.role ?? 'system',
            content: original.content ?? '',
            injection_position: 0,
            injection_depth: 4,
            injection_order: DEFAULT_ORDER,
            injection_trigger: [],
            forbid_overrides: false,
        };
    }

    function place(position: string) {
        prompt.injection_position = Number(position);
        if (prompt.injection_position === 1) {
            prompt.injection_depth ??= 4;
            prompt.injection_order ??= DEFAULT_ORDER;
        }
    }

    function trigger(value: string, checked: boolean) {
        const list = prompt.injection_trigger ?? [];
        prompt.injection_trigger = checked ? [...list, value] : list.filter((item) => item !== value);
    }
</script>

<form
    class="space-y-3"
    onsubmit={(event) => {
        event.preventDefault();
        finish(true);
    }}
>
    <button class="chat-option text-soft" bind:this={back} type="button" onclick={() => finish(false)}>
        <ArrowLeft size={16} /> {history ? 'Prompt Manager' : 'Cancel edit'}
    </button>
    <h3 class="font-semibold wrap-anywhere">{prompt.name || 'New prompt'}</h3>
    {#if !history}
        <label class="block">
            Name
            <input class="field" required pattern=".*\S.*" bind:value={prompt.name} />
        </label>
        {#if !source}
            <label class="block">
                Content
                <textarea
                    class="field h-auto py-2 text-base sm:text-sm"
                    rows="8"
                    value={prompt.content ?? ''}
                    oninput={(event) => (prompt.content = event.currentTarget.value)}
                ></textarea>
            </label>
        {/if}
    {/if}
    {#if source}
        <p class="text-sm text-soft">Filled from {source} when the prompt is built.</p>
    {/if}
    {#if inspection}
        <section class="space-y-2 rounded-xl border border-edge p-3 text-sm">
            <h4 class="font-medium">Preview{inHistory ? '' : ' · ' + (inspection.counts[id] ?? 0) + ' tokens'}</h4>
            {#if inHistory && messages?.length}
                <p class="text-xs text-soft">
                    This message can include other instructions at the same depth. Its tokens count toward Chat History.
                </p>
            {/if}
            {#if inspection.overridden.includes(id)}<p class="text-accent">Overridden by the character card</p>{/if}
            {#each messages ?? [] as message, index (index)}
                <p class="text-xs text-soft capitalize">{message.role}</p>
                <p class="whitespace-pre-wrap wrap-anywhere">{message.content}</p>
            {:else}
                <p class="text-soft">No messages here for this chat.</p>
            {/each}
        </section>
    {:else if source}
        <p class="text-sm text-soft">Choose Inspect prompt in an open chat to see its text.</p>
    {/if}
    {#if !history}
        <label class="block">
            Role
            <select
                class="field"
                value={prompt.role ?? 'system'}
                onchange={(event) => (prompt.role = event.currentTarget.value)}
            >
                <option value="system">System</option>
                <option value="user">User</option>
                <option value="assistant">Assistant</option>
            </select>
        </label>
        <label class="block">
            Placement
            <select
                class="field"
                value={String(prompt.injection_position ?? 0)}
                onchange={(event) => place(event.currentTarget.value)}
            >
                <option value="0">Relative to other prompts</option>
                <option value="1">In chat</option>
            </select>
        </label>
        {#if prompt.injection_position === 1}
            <div class="grid grid-cols-2 gap-3">
                <label>
                    Depth<input
                        class="field"
                        type="number"
                        required
                        min="0"
                        max="9999"
                        bind:value={prompt.injection_depth}
                    />
                </label>
                <label>
                    Order<input
                        class="field"
                        type="number"
                        required
                        min="0"
                        max="9999"
                        bind:value={prompt.injection_order}
                    />
                </label>
            </div>
            <p class="text-xs text-soft">
                Depth 0 goes after the last message. At the same depth, lower orders come first.
            </p>
        {/if}
        <details class="rounded-xl border border-edge px-3">
            <summary class="cursor-pointer py-3">
                {source ? 'Role and placement' : 'Triggers'} · {prompt.injection_trigger?.length || 'All replies'}
            </summary>
            <p class="text-xs text-soft">
                {source
                    ? 'Choose when to apply this role and placement. Other replies use the defaults. To exclude the text, uncheck the marker in Prompt order.'
                    : 'Leave all unchecked to use this prompt for every reply.'}
            </p>
            <div class="grid grid-cols-2 gap-x-1 text-[13px]">
                {#each triggers as value (value)}
                    <label class="flex min-h-11 items-center gap-1.5 capitalize">
                        <input
                            type="checkbox"
                            class="accent-accent"
                            checked={prompt.injection_trigger?.includes(value) ?? false}
                            onchange={(event) => trigger(value, event.currentTarget.checked)}
                        />{value}
                    </label>
                {/each}
            </div>
        </details>
        {#if id === 'main' || id === 'jailbreak'}
            <label class="flex min-h-11 items-center gap-2">
                <input
                    type="checkbox"
                    class="accent-accent"
                    checked={!!prompt.forbid_overrides}
                    onchange={(event) => (prompt.forbid_overrides = event.currentTarget.checked)}
                />
                Prevent card overrides
            </label>
        {/if}
        {#if original}
            <button type="button" class="chat-option text-soft" onclick={reset}>Restore default</button>
        {/if}
    {/if}
    <div class="sticky bottom-0 bg-glass py-2 backdrop-blur-md">
        <button class="primary w-full" type="submit">Done</button>
    </div>
</form>
