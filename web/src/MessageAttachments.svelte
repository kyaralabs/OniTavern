<script lang="ts">
    import ChevronLeft from '@lucide/svelte/icons/chevron-left';
    import ChevronRight from '@lucide/svelte/icons/chevron-right';
    import FileText from '@lucide/svelte/icons/file-text';
    import { chatRow } from '../../shared/contracts/responses.ts';
    import { attachmentUrl, messageAttachments } from './attachments.ts';
    import type { ChatSession } from './chat-session.svelte.ts';

    let {
        attachments,
        chat,
        index,
        title,
    }: {
        attachments: ReturnType<typeof messageAttachments>;
        chat: ChatSession;
        index: number;
        title: unknown;
    } = $props();

    const gallery = $derived(attachments.display === 'gallery' && attachments.media.length > 1 && !!chat.metadata);

    function step(direction: number) {
        const { media, index: current } = attachments;
        const row = chat.messages[index];
        const selected = (current + media.length + direction) % media.length;
        const media_index = attachments.mediaSlots[selected];
        const extra: Record<string, unknown> = { ...chatRow.parse(row).extra, media_index };
        // A legacy image may be absent from image_swipes. Keep the whole gallery
        // when replacing the selected URL with a numeric index.
        if (extra.image || extra.image_swipes) {
            extra.media = messageAttachments(extra).rawMedia;
            extra.media_display = 'gallery';
            delete extra.image;
            delete extra.image_swipes;
        }
        chat.saveEdit(index, { ...row, extra }, {});
    }
</script>

<div class="mt-2 grid justify-items-start gap-2">
    {#each gallery ? [attachments.media[attachments.index]] : attachments.media as item, i (i)}
        {const src = $derived(attachmentUrl(item.url))}
        {const label = $derived(item.title || (typeof title === 'string' && title) || 'Attached image')}
        {#if src && item.type === 'image'}
            {#key src}
                <a href={src} target="_blank" rel="noreferrer" class="max-w-full" title={label}>
                    <img
                        class="peer max-h-[42dvh] rounded-lg object-contain"
                        {src}
                        alt={label}
                        onerror={(event) => event.currentTarget.setAttribute('hidden', '')}
                    />
                    <span class="hidden text-sm text-soft peer-[[hidden]]:inline">Image unavailable</span>
                </a>
            {/key}
        {:else if src && (item.type === 'audio' || item.type === 'video')}
            <a href={src} download class="text-sm text-accent underline">Download {item.type}</a>
        {:else}
            <span class="text-sm text-soft">Media unavailable</span>
        {/if}
    {/each}
    {#if gallery}
        <div class="flex items-center gap-1 text-[13px] text-soft">
            {#each [-1, 1] as direction (direction)}
                {#if direction === 1}
                    <span class="tabular-nums" aria-live="polite">
                        {attachments.index + 1} / {attachments.media.length}
                    </span>
                {/if}
                <button
                    class="drawer-action"
                    disabled={!!chat.pending || !!chat.saveError}
                    aria-label={direction === -1 ? 'Previous image' : 'Next image'}
                    onclick={() => step(direction)}
                >
                    {#if direction === -1}<ChevronLeft size={17} />{:else}<ChevronRight size={17} />{/if}
                </button>
            {/each}
        </div>
    {/if}
    {#each attachments.files as file, i (i)}
        {const href = $derived(
            file.text ? 'data:text/plain;charset=utf-8,' + encodeURIComponent(file.text) : attachmentUrl(file.url),
        )}
        {#if href}
            <a
                class="flex min-h-10 max-w-full items-center gap-2 rounded-lg border border-edge bg-ink/5 px-3 text-sm hover:bg-ink/10"
                {href}
                download={/\.(pdf|epub|html?)$/i.test(file.name) ? file.name + '.txt' : file.name}
                title={'Download ' + file.name}
            >
                <FileText size={17} class="shrink-0 text-accent" />
                <span class="truncate">{file.name}</span>
            </a>
        {:else}
            <span class="text-sm text-soft">{file.name} unavailable</span>
        {/if}
    {/each}
</div>
