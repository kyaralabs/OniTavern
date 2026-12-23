<script lang="ts">
    import { api } from './api.ts';
    import type { Connection } from './connection.svelte.ts';
    import { fields, string } from './fields.ts';

    let { connection }: { connection: Connection } = $props();
    const key = 'vertexai_service_account_json';
    const current = $derived(connection.keys?.[key]?.find((entry) => entry.active));
    let value = $state('');
    let error = $state('');
    let status = $state('');

    async function change(remove = false) {
        error = status = '';
        const id = current?.id;
        const json = value.trim();
        let label = '';
        if (remove) {
            if (
                !id ||
                !confirm(
                    'Delete the active service account? If other accounts are saved, the first will become active.',
                )
            )
                return;
        } else {
            try {
                const account = fields(JSON.parse(json));
                const missing = ['project_id', 'private_key', 'client_email', 'client_id'].filter(
                    (field) => !string(account[field]).trim(),
                );
                if (account.type !== 'service_account') error = 'Expected a service_account file.';
                else if (missing.length) error = 'Missing fields — ' + missing.join(', ');
                if (error) return;
                label = string(account.client_email);
            } catch {
                error = 'Enter a JSON service account file.';
                return;
            }
        }
        try {
            await connection.changeKey(key, () =>
                remove
                    ? api('POST /api/secrets/delete', { body: { key, id } })
                    : api('POST /api/secrets/write', { body: { key, value: json, label } }),
            );
            value = '';
            status = remove ? 'Account deleted.' : 'Account saved.';
        } catch {
            error = 'Could not confirm the change. Reload before trying again.';
        }
    }
</script>

<div class="space-y-2 text-sm">
    {#if current}
        <p class="wrap-anywhere">Active account · {current.label || 'Saved account'}</p>
    {/if}
    <label class="block">
        Service account JSON
        <input
            type="password"
            class="field"
            placeholder="Paste JSON"
            autocomplete="off"
            bind:value
            oninput={() => (error = status = '')}
        />
    </label>
    <p class="text-[13px] text-soft">Saving or deleting an account takes effect immediately on both pages.</p>
    <div class="flex flex-wrap gap-3">
        <button
            type="button"
            class="min-h-11 text-accent disabled:opacity-50"
            disabled={!value.trim() || connection.generating}
            onclick={() => change()}
        >
            Validate and save account
        </button>
        {#if current}
            <button
                type="button"
                class="min-h-11 text-soft"
                disabled={connection.generating}
                onclick={() => change(true)}
            >
                Delete account
            </button>
        {/if}
    </div>
    {#if error}<p role="alert" class="text-accent">{error}</p>{/if}
    {#if status}<p role="status">{status}</p>{/if}
</div>
