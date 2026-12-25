<script lang="ts">
    import ChevronDown from '@lucide/svelte/icons/chevron-down';
    import { toast } from 'svelte-sonner';
    import type { Settings } from '../../shared/contracts/settings.ts';
    import type { Connection } from './connection.svelte.ts';
    import { fields } from './fields.ts';

    let { connection, settings, blocked }: { connection: Connection; settings: Settings; blocked: boolean } = $props();
    const power = $derived(settings.power_user);
    const enter = $derived(String(power?.send_on_enter ?? 0));
    const account = $derived(fields(settings.accountStorage));
    const options = $derived([
        ['continue_on_send', 'Continue on empty send', !!power?.continue_on_send],
        ['confirm', 'Ask before regenerating with Ctrl+Enter', account.RegenerateWithCtrlEnter !== 'true'],
        ['swipes', 'Allow swipes', settings.swipes !== false],
        ['gestures', 'Touch gestures for swipes', power?.gestures !== false],
        ['enable_md_hotkeys', 'Markdown shortcuts', !!power?.enable_md_hotkeys],
    ] as const);
    const shortcuts = [
        ['Shift+Enter', 'New line'],
        ['↑', 'Edit last message'],
        ['Ctrl+↑', 'Edit your last message'],
        ['Ctrl+Enter', 'Regenerate or save an edit'],
        ['Alt+Enter', 'Continue reply'],
        ['← / →', 'Switch swipes'],
        ['Esc', 'Stop, cancel or close'],
        ['Ctrl+Shift+↑', 'Start of context'],
        ['Ctrl+Shift+↓', 'Latest message'],
    ];

    async function change(key: string, value: boolean | number) {
        const edits =
            key === 'confirm'
                ? { accountStorage: { ...account, RegenerateWithCtrlEnter: String(!value) } }
                : key === 'swipes'
                  ? { swipes: value }
                  : { power_user: { ...power, [key]: value } };
        if (await connection.savePreferences(settings, { ...settings, ...edits })) return true;
        toast.error('Could not save chat controls. Try again.');
        return false;
    }
</script>

<fieldset class="mt-4 min-w-0" disabled={blocked}>
    <legend class="mb-1 font-semibold">Chat</legend>
    <label class="flex min-h-11 items-center justify-between gap-2">
        Enter to send
        <select
            class="field mt-0 w-36"
            value={enter}
            onchange={async (event) => {
                const target = event.currentTarget;
                if (!(await change('send_on_enter', Number(target.value)))) target.value = enter;
            }}
        >
            <option value="0">On desktop</option>
            <option value="1">Always</option>
            <option value="-1">Never</option>
        </select>
    </label>
    <details class="group mt-2 border-y border-edge">
        <summary class="flex min-h-11 cursor-pointer items-center justify-between gap-2 font-medium">
            Keyboard shortcuts <ChevronDown size={16} class="group-open:rotate-180" />
        </summary>
        {#each options as [key, label, checked] (key)}
            <label class="flex min-h-11 items-center justify-between gap-2 sm:min-h-9 has-disabled:opacity-50">
                {label}
                <input
                    type="checkbox"
                    class="size-4 shrink-0 accent-accent"
                    {checked}
                    disabled={key === 'gestures' && settings.swipes === false}
                    onchange={async (event) => {
                        const target = event.currentTarget;
                        if (!(await change(key, target.checked))) target.checked = checked;
                    }}
                />
            </label>
        {/each}
        {#if power?.enable_md_hotkeys}
            <p class="mt-1 mb-3 text-[13px] text-soft">
                Use Ctrl+B for bold, Ctrl+I for italics, Ctrl+U for underline, Ctrl+K for code and Ctrl+Shift+~ for
                strikethrough.
            </p>
        {/if}
        <dl class="mt-2 space-y-2 border-t border-edge pt-3 text-[13px]">
            {#each shortcuts as [key, action] (key)}
                <div class="flex items-center justify-between gap-2">
                    <dt class="text-soft">{action}</dt>
                    <dd><kbd class="rounded bg-ink/8 px-1.5 py-0.5 whitespace-nowrap">{key}</kbd></dd>
                </div>
            {/each}
        </dl>
        <p class="mt-3 mb-4 text-[13px] text-soft">
            Clear the message box to edit, regenerate or switch swipes. Pressing → on the last swipe can generate a new
            reply.
        </p>
    </details>
</fieldset>
