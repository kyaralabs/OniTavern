<script lang="ts">
    import { toast } from 'svelte-sonner';
    import type { Connection } from './connection.svelte.ts';

    let { connection }: { connection: Connection } = $props();

    async function change(input: HTMLSelectElement) {
        if (await connection.saveAvatarStyle(Number(input.value))) return;
        input.value = String(connection.avatarStyle);
        if (!connection.stale) toast.error('Could not save the avatar shape. Try again.');
    }
</script>

{#if connection.loading}
    <p role="status">Loading settings…</p>
{:else if !connection.ready || connection.stale}
    <p role="alert">
        {connection.stale ? 'Settings changed in another tab.' : 'Could not load settings.'}
    </p>
    {#if connection.dirty}
        <p class="mt-2 text-soft">Check your unsaved edits in AI before reloading.</p>
    {:else}
        <button class="primary mt-3" onclick={() => connection.load()}>Reload settings</button>
    {/if}
{:else}
    <label class="flex items-center justify-between gap-2">
        Avatar shape
        <select
            class="field mt-0 w-36"
            value={String(connection.avatarStyle)}
            disabled={!!connection.pending}
            onchange={(event) => change(event.currentTarget)}
        >
            <option value="1">Portrait</option>
            <option value="0">Circle</option>
            <option value="2">Square</option>
            <option value="3">Rounded</option>
        </select>
    </label>
    <p class="mt-2 text-[13px] text-soft">
        Changes save immediately in both interfaces.
        {#if connection.migrated}Saving also updates older settings.{/if}
    </p>
{/if}
