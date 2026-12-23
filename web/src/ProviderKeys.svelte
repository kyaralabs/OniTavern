<script lang="ts">
    import ArrowLeft from '@lucide/svelte/icons/arrow-left';
    import Check from '@lucide/svelte/icons/check';
    import ChevronDown from '@lucide/svelte/icons/chevron-down';
    import Plus from '@lucide/svelte/icons/plus';
    import { onMount } from 'svelte';
    import { toast } from 'svelte-sonner';
    import { api } from './api.ts';
    import type { Connection } from './connection.svelte.ts';
    import { fields, string } from './fields.ts';

    let { connection, name, key, close }: { connection: Connection; name: string; key: string; close: () => void } =
        $props();
    const account = $derived(key === 'vertexai_service_account_json');
    const entries = $derived(connection.keys?.[key] ?? []);
    const noun = $derived(account ? 'account' : 'key');
    type Entry = (typeof entries)[number];
    let adding = $state(false);
    let value = $state('');
    let label = $state('');
    let error = $state('');
    let revealed = $state('');
    let canReveal = $state(false);

    onMount(() => {
        void api('POST /api/secrets/settings', {}).then(
            (settings) => (canReveal = settings.allowKeysExposure),
            () => (canReveal = false),
        );
    });

    function cancel() {
        adding = false;
        label = value = error = '';
    }

    async function copy(button: HTMLButtonElement, text: string) {
        try {
            if (navigator.clipboard) await navigator.clipboard.writeText(text);
            else {
                // Plain HTTP on a LAN needs a selection inside the drawer's focus trap.
                const field = document.createElement('textarea');
                field.className = 'sr-only';
                field.readOnly = true;
                field.value = text;
                button.after(field);
                try {
                    field.select();
                    if (!document.execCommand('copy')) throw new Error('Copy failed.');
                } finally {
                    field.remove();
                    button.focus({ preventScroll: true });
                }
            }
            toast.success('Copied.');
        } catch {
            toast.error('Clipboard unavailable. Select the text to copy it.');
        }
    }

    function accountLabel(json: string) {
        try {
            const data = fields(JSON.parse(json));
            const missing = ['project_id', 'private_key', 'client_email', 'client_id'].filter(
                (field) => !string(data[field]).trim(),
            );
            if (data.type !== 'service_account') error = 'Expected a service_account file.';
            else if (missing.length) error = 'Missing fields — ' + missing.join(', ');
            return string(data.client_email);
        } catch {
            error = 'Enter a JSON service account file.';
        }
    }

    async function change(...[action, entry]: ['add'] | ['use' | 'rename' | 'delete', Entry]) {
        error = revealed = '';
        try {
            if (action === 'add') {
                const text = value.trim();
                const email = account ? accountLabel(text) : '';
                if (error || (!text && !confirm('Save an empty API key and make it active?'))) return;
                const body = { key, value: text, label: label.trim() || email || new Date().toLocaleString() };
                const { id } = await connection.changeKey(key, () => api('POST /api/secrets/write', { body }));
                cancel();
                if (entries.some((item) => item.id === id && item.active)) return toast.success('Saved and active.');
            } else {
                const { id } = entry;
                const body = { key, id };
                if (action === 'delete') {
                    const note =
                        entry.active && entries.length > 1
                            ? ' The first remaining ' + noun + ' will become active.'
                            : '';
                    if (!confirm('Delete ' + (entry.label || 'this ' + noun) + '?' + note)) return;
                    await connection.changeKey(key, () => api('POST /api/secrets/delete', { body }));
                    if (!entries.some((item) => item.id === id)) return toast.success('Deleted.');
                } else if (action === 'rename') {
                    const title = prompt('New label', entry.label ?? '')?.trim();
                    if (!title || title === entry.label) return;
                    await connection.changeKey(key, () =>
                        api('POST /api/secrets/rename', { body: { ...body, label: title } }),
                    );
                    if (entries.some((item) => item.id === id && item.label === title))
                        return toast.success('Label updated.');
                } else {
                    await connection.changeKey(key, () => api('POST /api/secrets/rotate', { body }));
                    if (entries.some((item) => item.id === id && item.active))
                        return toast.success('Active ' + noun + ' changed.');
                }
            }
            error = 'The saved list changed. Check the selection and try again.';
        } catch {
            error = 'Could not confirm the change. Reload before trying again.';
        }
    }
</script>

<fieldset class="min-w-0 space-y-3 pb-3 disabled:opacity-70" disabled={connection.savingKey}>
    <button class="chat-option text-soft" onclick={close}><ArrowLeft size={16} /> Connection</button>
    <h3 class="font-semibold">{name} {account ? 'service accounts' : 'API keys'}</h3>
    <p class="text-sm text-soft">Changes take effect immediately on both pages. Adding a {noun} makes it active.</p>
    {#if !connection.keys || !(key in connection.keys)}
        <p role="alert">{error || 'Could not load saved keys. Reload to try again.'}</p>
    {:else}
        {#each entries as entry (entry.id)}
            <details
                class="group rounded-xl border border-edge"
                ontoggle={(e) => {
                    if (!e.currentTarget.open && revealed === entry.id) revealed = '';
                }}
            >
                <summary class="flex min-h-14 cursor-pointer items-center gap-2 px-3 py-2">
                    <span class="min-w-0 grow">
                        <span class="block font-medium wrap-anywhere">{entry.label || 'Unlabeled'}</span>
                        <span class="block font-mono text-xs text-soft">
                            {account
                                ? entry.id.slice(0, 8)
                                : '•••••••' +
                                  (entry.value.length >= 10 ? entry.value.slice(-3).replaceAll('*', '•') : '•••')}
                        </span>
                    </span>
                    {#if entry.active}
                        <span class="flex items-center gap-1 text-sm text-accent"><Check size={16} />Active</span>
                    {/if}
                    <ChevronDown size={16} class="shrink-0 group-open:rotate-180" />
                </summary>
                <div class="space-y-2 border-t border-edge p-3 text-sm">
                    {#if !entry.active}
                        <button
                            class="primary w-full"
                            disabled={connection.generating}
                            onclick={() => change('use', entry)}
                        >
                            Use this {noun}
                        </button>
                    {/if}
                    <p class="text-xs wrap-anywhere select-all text-soft">
                        ID · <span class="select-all">{entry.id}</span>
                    </p>
                    {#if canReveal && revealed === entry.id}
                        <code class="block max-h-32 overflow-auto rounded-lg bg-ink/5 p-2 wrap-anywhere select-all">
                            {entry.value || '(empty)'}
                        </code>
                    {/if}
                    <div class="flex flex-wrap gap-x-4">
                        <button class="min-h-11" onclick={() => change('rename', entry)}>Rename</button>
                        <button class="min-h-11" onclick={(event) => copy(event.currentTarget, entry.id)}>
                            Copy ID
                        </button>
                        {#if canReveal}
                            <button class="min-h-11" onclick={() => (revealed = revealed === entry.id ? '' : entry.id)}>
                                {revealed === entry.id ? 'Hide' : 'Reveal'}
                            </button>
                            <button class="min-h-11" onclick={(event) => copy(event.currentTarget, entry.value)}>
                                Copy {account ? 'JSON' : 'key'}
                            </button>
                        {/if}
                        <button
                            class="min-h-11 text-accent"
                            disabled={connection.generating}
                            onclick={() => change('delete', entry)}
                        >
                            Delete
                        </button>
                    </div>
                </div>
            </details>
        {/each}
        {#if adding || !entries.length}
            <form
                class="space-y-3"
                onsubmit={(e) => {
                    e.preventDefault();
                    void change('add');
                }}
            >
                <label class="block">
                    {account ? 'Service account JSON' : 'API key'}
                    <input
                        type="password"
                        class="field"
                        placeholder={account ? 'Paste JSON' : 'Paste key'}
                        autocomplete="off"
                        bind:value
                        oninput={() => (error = '')}
                    />
                </label>
                <label class="block">
                    Label <span class="text-soft">(optional)</span>
                    <input class="field" autocomplete="off" bind:value={label} />
                </label>
                <button
                    class="primary w-full"
                    type="submit"
                    disabled={connection.generating || (account && !value.trim())}
                >
                    {account ? 'Validate and save account' : 'Save key'}
                </button>
                {#if entries.length}
                    <button class="chat-option justify-center" type="button" onclick={cancel}>Cancel</button>
                {/if}
            </form>
        {:else}
            <button class="chat-option justify-center border border-edge" onclick={() => (adding = true)}>
                <Plus size={16} />Add {noun}
            </button>
        {/if}
        {#if error}<p role="alert" class="text-accent">{error}</p>{/if}
    {/if}
</fieldset>
