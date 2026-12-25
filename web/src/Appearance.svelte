<script lang="ts">
    import ChevronDown from '@lucide/svelte/icons/chevron-down';
    import ChevronRight from '@lucide/svelte/icons/chevron-right';
    import { toast } from 'svelte-sonner';
    import type { Snippet } from 'svelte';
    import { prefersReducedMotion } from 'svelte/motion';
    import { colors, defaults, positions, scale, toastPosition } from './appearance.ts';
    import type { Connection } from './connection.svelte.ts';
    import { string } from './fields.ts';
    import ThemeFiles from './ThemeFiles.svelte';
    import ChatControls from './ChatControls.svelte';
    import { pickerColor, storedColor } from './color.ts';

    let {
        connection,
        skipCSS,
        image,
        locked,
        openBackground,
        css = $bindable(),
    }: {
        connection: Connection;
        skipCSS: boolean;
        image?: string;
        locked: boolean;
        openBackground: () => void;
        css?: { text: string; original: string };
    } = $props();

    let working = $state(false);
    const settings = $derived(connection.settings);
    const power = $derived(settings?.power_user);
    const blocked = $derived(
        working || !!connection.pending || !!connection.loading || connection.stale || connection.generating,
    );
    const savedCSS = $derived(string(power?.custom_css));
    const conflict = $derived(css && css.original !== savedCSS);
    const flags = {
        timestamp_model_icon: 'Model icon',
        timer_enabled: 'Generation time',
        message_token_count_enabled: 'Saved token count',
        mesIDDisplay_enabled: 'Message number',
        show_swipe_num_all_messages: 'Swipe numbers on all replies',
        hideChatAvatars_enabled: 'Hide avatars',
        expand_message_actions: 'Expand message actions',
        click_to_edit: 'Click text to edit',
        compact_input_area: 'Compact message box',
    };

    async function change(key: string, value: string | number | boolean) {
        if (
            settings &&
            !blocked &&
            (await connection.savePreferences(settings, {
                ...settings,
                power_user: { ...power, [key]: value },
            }))
        )
            return true;
        toast.error('Could not save your appearance. Try again.');
        return false;
    }

    async function saveCSS() {
        if (!css || conflict) return;
        const text = css.text;
        if (await change('custom_css', text)) css = undefined;
    }

    async function setColor(key: string, input: HTMLInputElement, previous: string) {
        const color = storedColor(input.value.trim());
        if (!color) toast.error('Enter a color such as #e8e7df or rgba(40, 35, 30, 0.8).');
        else if (await change(key, color)) {
            if (input.type !== 'color') input.value = color;
            return;
        }
        input.value = input.type === 'color' ? pickerColor(previous) : previous;
    }
</script>

{#snippet toggle(
    key: keyof typeof defaults | 'custom_css_enabled',
    label: string,
    fallback: unknown = key === 'custom_css_enabled' || defaults[key],
)}
    {const checked = $derived(!!(power?.[key] ?? fallback))}
    <label class="flex min-h-11 items-center justify-between gap-2 sm:min-h-9">
        {label}
        <input
            type="checkbox"
            class="size-4 shrink-0 accent-accent"
            {checked}
            onchange={async (event) => {
                const target = event.currentTarget;
                if (!(await change(key, target.checked))) target.checked = checked;
            }}
        />
    </label>
{/snippet}

{#snippet slider(
    key: 'chat_width' | 'font_scale' | 'blur_strength' | 'shadow_width',
    label: string,
    min: number,
    max: number,
    disabled = false,
)}
    {const factor = $derived(key === 'font_scale' ? 100 : 1)}
    {const value = $derived(Math.round(factor * scale(power?.[key], min / factor, max / factor, defaults[key])))}
    <label class="mt-2 block has-disabled:opacity-50">
        <span class="flex items-center justify-between gap-2">
            {label}
            <span class="text-sm text-soft tabular-nums">
                {value}{key === 'chat_width' || key === 'font_scale' ? '%' : ' px'}
            </span>
        </span>
        <input
            type="range"
            class="block h-8 w-full cursor-pointer accent-accent"
            {min}
            {max}
            {disabled}
            {value}
            aria-label={label}
            onchange={async (event) => {
                const target = event.currentTarget;
                if (!(await change(key, target.valueAsNumber / factor))) target.value = String(value);
            }}
        />
    </label>
{/snippet}

{#snippet choice(
    key: 'avatar_style' | 'chat_display' | 'media_display' | 'toastr_position',
    label: string,
    options: string[],
    selected: string,
)}
    <label class="mt-2 flex flex-wrap items-center justify-between gap-1">
        {label}
        <select
            class="field mt-0 w-36 max-w-full"
            value={selected}
            onchange={async (event) => {
                const target = event.currentTarget;
                const value = target.value;
                if (!(await change(key, key === 'avatar_style' || key === 'chat_display' ? Number(value) : value)))
                    target.value = selected;
            }}
        >
            {#each options as option, i (option)}
                <option
                    value={
                        key === 'toastr_position'
                            ? 'toast-' + option
                            : key === 'media_display'
                              ? option.toLowerCase()
                              : String(i)
                    }
                >
                    {option[0].toUpperCase() + option.slice(1).replace('-', ' ')}
                </option>
            {/each}
        </select>
    </label>
{/snippet}

{#snippet section(label: string, children: Snippet)}
    <details class="group border-t border-edge">
        <summary class="flex min-h-11 cursor-pointer items-center justify-between gap-2 font-medium">
            {label}<ChevronDown size={16} class="shrink-0 text-soft group-open:rotate-180" />
        </summary>
        <div class="pb-3">{@render children()}</div>
    </details>
{/snippet}

<div class="mb-4 px-2">
    <h3 class="mt-1 mb-2 font-semibold">Appearance</h3>
    {#if connection.loading}
        <p role="status">Loading settings…</p>
    {:else if !settings || connection.stale}
        <p role="alert">{connection.stale ? 'Settings may be out of date.' : 'Could not load settings.'}</p>
        {#if connection.dirty}
            <p class="mt-2 text-soft">Check your unsaved edits in AI before reloading.</p>
        {:else}
            <button class="primary mt-3" onclick={() => connection.load()}>Reload settings</button>
        {/if}
    {:else}
        <ThemeFiles {connection} {settings} bind:busy={working} blocked={blocked || !!css} />
        {#if css}<p class="mt-2 text-[13px] text-accent">Save or discard custom CSS before changing themes.</p>{/if}
        <fieldset disabled={blocked} class="min-w-0">
            <button
                aria-label="Background"
                class="mt-2 flex w-full items-center gap-3 rounded-lg border border-edge p-2 text-left hover:bg-ink/5"
                onclick={openBackground}
            >
                <span class="h-10 w-16 shrink-0 overflow-hidden rounded-md bg-ink/5">
                    {#if image}<img src={image} alt="" class="size-full object-cover" />{/if}
                </span>
                <span class="grow">
                    Background<span class="block text-[13px] text-soft">
                        {locked ? 'Locked to this chat' : 'All chats'}
                    </span>
                </span>
                <ChevronRight class="shrink-0 text-soft" size={16} />
            </button>
            {@render slider('font_scale', 'Text size', 50, 150)}
            {@render toggle('timestamps_enabled', 'Timestamps')}
            <p class="mt-1 mb-3 text-[13px] text-soft">
                Changes save in both interfaces. {#if connection.migrated}Saving also updates older settings.{/if}
            </p>
            {@render section('Layout', layout)}
            {@render section('Message display', messages)}
            {@render section('Theme colors', palette)}
            {@render section('Effects and motion', effects)}
            {@render section('Custom CSS', styles)}
        </fieldset>
        <ChatControls {connection} {settings} {blocked} />
    {/if}
</div>

{#snippet layout()}
    {@render slider('chat_width', 'Chat width', 25, 100)}
    <p class="mb-2 text-[13px] text-soft">
        At least 320 px, up to the space beside the sidebar. Phones use the full width.
    </p>
    {@render choice(
        'avatar_style',
        'Avatar shape',
        ['Circle', 'Portrait', 'Square', 'Rounded'],
        String(connection.avatarStyle),
    )}
    {@render choice('chat_display', 'Chat style', ['Flat', 'Bubbles', 'Document'], String(power?.chat_display ?? 0))}
    {@render choice('media_display', 'Media style', ['List', 'Gallery'], string(power?.media_display) || 'list')}
    {@render choice(
        'toastr_position',
        'Notifications',
        [...positions],
        'toast-' + toastPosition(power?.toastr_position),
    )}
    {@render toggle('waifuMode', 'Visual novel mode')}
    {@render toggle('hotswap_enabled', 'Favourite shortcuts')}
{/snippet}

{#snippet messages()}
    {#if power?.chat_display === 2}
        <p class="mb-2 text-[13px] text-soft">Document style hides names, avatars and message details.</p>
    {/if}
    {#each Object.entries(flags) as [key, label] (key)}
        {const field = $derived(key as keyof typeof flags)}
        {@render toggle(field, label, key === 'click_to_edit' ? power?.chat_display === 2 : defaults[field])}
    {/each}
{/snippet}

{#snippet palette()}
    <p class="text-[13px] text-soft">
        Pick a color or enter a CSS value with opacity. Message colors apply to Bubbles.
    </p>
    {#each Object.entries(colors) as [key, [label, , fallback]] (key)}
        {const value = $derived(string(power?.[key]) || fallback)}
        <div class="mt-3">
            {label}
            <span class="mt-1 flex items-center gap-2">
                <input
                    type="color"
                    class="size-10 shrink-0 cursor-pointer"
                    aria-label={'Pick ' + label}
                    value={pickerColor(value)}
                    onchange={(event) => setColor(key, event.currentTarget, value)}
                />
                <input
                    class="field mt-0 min-w-0 text-sm"
                    aria-label={label + ' color'}
                    {value}
                    onchange={(event) => setColor(key, event.currentTarget, value)}
                />
            </span>
        </div>
    {/each}
{/snippet}

{#snippet effects()}
    {#if prefersReducedMotion.current}
        <p class="py-2 text-sm text-soft">Your device has reduced motion turned on.</p>
    {:else}
        {@render toggle('reduced_motion', 'Reduce motion')}
    {/if}
    {@render toggle('fast_ui_mode', 'Disable blur')}
    {@render slider('blur_strength', 'Blur strength', 0, 30, power?.fast_ui_mode !== false)}
    {@render toggle('noShadows', 'Disable text shadows')}
    {@render slider('shadow_width', 'Shadow width', 0, 5, !!power?.noShadows)}
{/snippet}

{#snippet styles()}
    {@render toggle('custom_css_enabled', 'Enable custom CSS')}
    {#if skipCSS}<p class="mb-2 text-accent">Custom CSS is off for this visit.</p>{/if}
    <textarea
        aria-label="Custom CSS"
        class="field mt-0 h-auto resize-y py-2 font-mono text-base sm:h-auto sm:text-sm"
        rows="8"
        placeholder={'.mes_text { line-height: 1.6; }'}
        spellcheck="false"
        value={css?.text ?? savedCSS}
        oninput={(event) => {
            const text = event.currentTarget.value;
            css = text === savedCSS ? undefined : { text, original: css?.original ?? savedCSS };
        }}
    ></textarea>
    {#if conflict}
        <p role="alert">Saved CSS changed while you were editing. Copy your edits before discarding them.</p>
    {/if}
    <div class="my-2 flex items-center gap-3">
        <button class="primary disabled:opacity-50" disabled={!css || conflict} onclick={saveCSS}>Save CSS</button>
        {#if css}<button class="min-h-11 text-soft" onclick={() => (css = undefined)}>Discard</button>{/if}
    </div>
    <p class="text-[13px] text-soft">
        Older selectors may need updates. Open <code>/next?no-css</code> to skip these styles without deleting them.
    </p>
{/snippet}
