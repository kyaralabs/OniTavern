<script lang="ts">
    import ArrowRight from '@lucide/svelte/icons/arrow-right';
    import Check from '@lucide/svelte/icons/check';
    import Save from '@lucide/svelte/icons/save';
    import type { Connection } from './connection.svelte.ts';

    let { connection, handoff }: { connection: Connection; handoff: (event: MouseEvent) => void } = $props();
</script>

{#if connection.loading}
    <p role="status" class="text-soft">Loading settings…</p>
{:else if !connection.ready}
    <p role="alert">{connection.error}</p>
    <button class="primary mt-4" onclick={() => connection.load()}>Try again</button>
{:else}
    <form
        onsubmit={(event) => {
            event.preventDefault();
            connection.save();
        }}
        novalidate
    >
        <h3 class="font-semibold">Custom (OpenAI-compatible)</h3>
        {#if connection.retired}
            <p role="status" class="mt-3 border-l-2 border-accent pl-3 text-sm">
                CometAPI was removed. Any saved keys and models stay separate from Custom.
            </p>
        {/if}
        <p class="mt-1 text-soft">
            {connection.active ? 'Custom is the current chat source.' : 'Saving switches both interfaces to Custom.'}
        </p>
        <fieldset class="mt-5 min-w-0 space-y-4" disabled={!!connection.pending}>
            <label class="block font-medium">
                Base URL
                <input
                    class="field"
                    type="url"
                    required
                    autocomplete="off"
                    spellcheck="false"
                    placeholder="http://localhost:1234/v1"
                    bind:value={connection.url}
                    aria-describedby="endpoint-help"
                />
                <span id="endpoint-help" class="mt-1.5 block text-[13px] font-normal text-soft">
                    The app adds <code>/chat/completions</code> automatically.
                </span>
            </label>
            <label class="block font-medium">
                Model ID <span class="font-normal text-soft">(optional)</span>
                <input
                    class="field"
                    autocomplete="off"
                    spellcheck="false"
                    autocapitalize="off"
                    placeholder="Model name on your server"
                    bind:value={connection.model}
                />
            </label>
        </fieldset>
        <div class="my-5 space-y-2 border-t border-edge pt-4 text-[13px] text-soft">
            <p>
                Any saved Custom API key and extra parameters will apply to this server. Manage them in the current
                interface.
            </p>
            {#if connection.autoConnect}
                <p>Auto-connect is on. After you save, opening the current interface will contact this server.</p>
            {/if}
            {#if connection.migrated}
                <p>Saving will also update older settings, as in the current interface.</p>
            {/if}
        </div>
        {#if connection.error}<p role="alert" class="mb-3 text-accent">{connection.error}</p>{/if}
        {#if connection.stale}
            <p role="alert">Settings changed in another tab. Copy any edits you want to keep before reloading.</p>
            <button type="button" class="primary mt-3 w-full" onclick={() => connection.load()}>Reload settings</button>
        {:else}
            <button
                class="primary w-full"
                type="submit"
                disabled={!!connection.pending || (connection.active && !connection.dirty && !connection.migrated)}
            >
                <Save size={17} />
                {connection.pending ? 'Saving…' : connection.active ? 'Save changes' : 'Save and use Custom'}
            </button>
            {#if connection.saved && !connection.dirty}
                <p role="status" class="mt-3 flex items-center justify-center gap-1.5">
                    <Check size={17} class="text-accent" /> Custom connection saved
                </p>
            {/if}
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
