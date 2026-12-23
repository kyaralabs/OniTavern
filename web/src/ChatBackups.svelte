<script lang="ts">
    import ArrowLeft from '@lucide/svelte/icons/arrow-left';
    import History from '@lucide/svelte/icons/history';
    import { getAbortSignal } from 'svelte';
    import { VList } from 'virtua/svelte';
    import { api } from './api.ts';
    import { readBackup } from './chat-copies.ts';

    let { busy, restore }: { busy: boolean; restore: (copy: ReturnType<typeof readBackup>) => void } = $props();

    let query = $state('');
    let selected = $state('');
    const backups = $derived(
        api('POST /api/backups/chat/get', { signal: getAbortSignal() }).then((rows) =>
            rows
                .map(({ file_name, mes, file_size }) => {
                    const stamp = /_(\d{8}-\d{6})(?:-(\d+))?\.jsonl$/.exec(file_name);
                    return { file_name, mes, file_size, date: stamp?.[1] ?? '', sequence: Number(stamp?.[2] ?? 0) };
                })
                .sort((a, b) => b.date.localeCompare(a.date) || b.sequence - a.sequence),
        ),
    );
    const preview = $derived(
        selected &&
            api('POST /api/backups/chat/download', {
                body: { name: selected },
                signal: getAbortSignal(),
            }).then(readBackup),
    );
</script>

<div class="mt-4 text-sm">
    {#if preview}
        <button class="flex min-h-11 items-center gap-2 text-accent" disabled={busy} onclick={() => (selected = '')}>
            <ArrowLeft size={16} /> All backups
        </button>
        <p class="font-medium wrap-anywhere">{selected}</p>
        {#await preview}
            <p class="mt-3 text-soft" role="status">Reading backup…</p>
        {:then copy}
            <p class="mt-1 text-soft">{copy.messages.length} {copy.messages.length === 1 ? 'message' : 'messages'}</p>
            <div class="my-4 grid max-h-[35dvh] gap-3 overflow-y-auto rounded-lg bg-ink/5 p-3 wrap-anywhere">
                {#each copy.messages.slice(-3) as row, index (index)}
                    <div>
                        {#if typeof row.name === 'string'}<p class="font-semibold">{row.name}</p>{/if}
                        <p class="line-clamp-3 text-soft">{row.mes || 'No message text'}</p>
                    </div>
                {:else}
                    <p class="text-soft">This backup contains only the chat settings.</p>
                {/each}
            </div>
            <button class="primary w-full" disabled={busy} onclick={() => restore(copy)}>
                {busy ? 'Restoring…' : 'Restore as new chat'}
            </button>
        {:catch}
            <p role="alert" class="mt-3 text-accent">Could not read a complete chat from this backup.</p>
        {/await}
    {:else}
        <input
            type="search"
            class="field text-base"
            aria-label="Search backups"
            placeholder="Search all backups"
            bind:value={query}
        />
        {#await backups}
            <p role="status" class="mt-3 text-soft">Loading backups…</p>
        {:then rows}
            {const search = $derived(query.trim().toLowerCase())}
            {const matches = $derived(
                rows.filter(
                    (item) => item.file_name.toLowerCase().includes(search) || item.mes.toLowerCase().includes(search),
                ),
            )}
            {#if matches.length}
                {#key search}
                    <VList
                        data={matches}
                        getKey={(item) => item.file_name}
                        class="mt-3 overscroll-contain"
                        style="height: min(48dvh, 23rem, {matches.length * 7}rem)"
                    >
                        {#snippet children(item)}
                            <button
                                class="flex w-full items-start gap-3 rounded-lg px-2 py-3 text-left hover:bg-ink/6 focus-visible:-outline-offset-2"
                                onclick={() => (selected = item.file_name)}
                            >
                                <History size={17} class="mt-0.5 shrink-0 text-accent" />
                                <span class="min-w-0">
                                    <span class="block font-medium wrap-anywhere">{item.file_name}</span>
                                    <span class="mt-1 block truncate text-soft">{item.mes}</span>
                                    <span class="text-xs text-soft">{item.file_size}</span>
                                </span>
                            </button>
                        {/snippet}
                    </VList>
                {/key}
            {:else}
                <p role="status" class="mt-3 text-soft">
                    {rows.length ? 'No matching backups.' : 'No chat backups yet.'}
                </p>
            {/if}
        {:catch}
            <p role="alert" class="mt-3 text-accent">Could not load backups.</p>
        {/await}
    {/if}
</div>
