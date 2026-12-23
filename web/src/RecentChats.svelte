<script lang="ts">
    import { getAbortSignal } from 'svelte';
    import { api } from './api.ts';
    import { chatDate, chatLink, ownerName, portrait } from './chat.ts';
    import Portrait from './Portrait.svelte';

    const batch = 20;
    let limit = $state(batch);
    let load = $state(0);
    const chats = $derived.by(() => {
        void load;
        return api('POST /api/chats/recent', { body: { max: limit + 1 }, signal: getAbortSignal() }).then((items) =>
            items.map((chat) => ({
                ...chat,
                name: ownerName(chat.avatar, chat.group),
                date: chatDate(chat.last_mes),
                href: chatLink(chat),
            })),
        );
    });
</script>

{#await chats}
    <p role="status" class="p-3 text-sm text-soft">Loading chats…</p>
{:then list}
    {#each list.slice(0, limit) as { name, date, href, avatar, file_id, mes } (href)}
        <a {href} class="flex items-center gap-3 rounded-xl p-3 text-left hover:bg-ink/8 focus-visible:bg-ink/8">
            <Portrait src={avatar ? portrait(avatar) : undefined} {name} size="size-11" />
            <span class="min-w-0 flex-1">
                <span class="flex items-baseline gap-2">
                    <span class="truncate font-semibold">{name}</span>
                    {#if date}
                        <time class="ml-auto shrink-0 text-xs text-soft" datetime={date.toISOString()}>
                            {date.toLocaleDateString()}
                        </time>
                    {/if}
                </span>
                <span class="block truncate text-sm text-soft">{file_id}</span>
                <span class="block truncate text-sm text-soft">{mes}</span>
            </span>
        </a>
    {:else}
        <p class="p-3 text-sm text-soft">Start a chat in the current interface to see it here.</p>
    {/each}
    {#if list.length > limit}
        <button class="min-h-11 w-full text-sm text-accent" onclick={() => (limit += batch)}>Show more chats</button>
    {/if}
{:catch}
    <p role="alert" class="p-3 text-sm">Could not load recent chats.</p>
    <button class="primary" onclick={() => load++}>Try again</button>
{/await}
