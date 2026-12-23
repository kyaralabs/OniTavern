<script lang="ts">
    import Trash2 from '@lucide/svelte/icons/trash-2';
    import type { Connection } from './connection.svelte.ts';
    import { presets, proxyApproval } from './providers.ts';
    import { fields } from './fields.ts';

    let { connection }: { connection: Connection } = $props();
    const draft = $derived(connection.draft);
    const proxy = $derived(draft.proxy);
    const available = $derived(
        presets(connection.settings ?? {}).filter((item) => item.url && !draft.deleted.includes(item.name)),
    );
    const existing = $derived(available.find((p) => p.name === proxy.name));
    const url = $derived(proxy.url.trim());
    const unconfirmed = $derived(url && fields(connection.settings?.accountStorage)[proxyApproval(url)] !== 'true');
    function change(name: string) {
        const preset = available.find((item) => item.name === name);
        connection.approved = '';
        draft.proxy = { name: preset?.name ?? '', url: preset?.url ?? '', password: preset?.password ?? '' };
    }
    function remove() {
        if (!existing || !confirm('Remove “' + existing.name + '” from saved proxies when you save?')) return;
        draft.deleted.push(existing.name);
        change('');
    }
</script>

<div class="space-y-3">
    <label class="block">
        Reverse proxy
        <select class="field" value={existing?.name ?? ''} onchange={(e) => change(e.currentTarget.value)}>
            <option value="">{url && !existing ? 'New proxy' : 'No proxy'}</option>
            {#each available as item, i (i)}<option value={item.name}>{item.name}</option>{/each}
        </select>
    </label>
    {#if url && !existing}
        <button type="button" class="chat-option" onclick={() => change('')}>Remove proxy</button>
    {/if}
    <label class="block text-sm">
        Proxy URL
        <input
            type="url"
            autocomplete="off"
            class="field"
            placeholder="https://example.com/v1"
            spellcheck="false"
            bind:value={proxy.url}
            oninput={() => (connection.approved = '')}
        />
    </label>
    {#if url}
        <label class="block text-sm">
            Proxy password
            <input type="password" class="field" autocomplete="off" bind:value={proxy.password} />
        </label>
        <label class="block text-sm">
            Save proxy as
            <input class="field" placeholder="Name (optional)" bind:value={proxy.name} />
        </label>
        {#if existing}
            <button type="button" class="chat-option" onclick={remove}><Trash2 size={16} />Delete saved proxy</button>
        {/if}
        <p class="text-sm text-soft">
            All providers that support a proxy will use this address. Save under a new name to keep the previous entry.
        </p>
        {#if unconfirmed}
            <label class="flex items-start gap-2 text-sm wrap-anywhere">
                <input
                    type="checkbox"
                    class="mt-1 shrink-0"
                    checked={connection.approved === url}
                    onchange={(e) => (connection.approved = e.currentTarget.checked ? url : '')}
                />I trust {url} with my messages and credentials.
            </label>
        {/if}
    {/if}
</div>
