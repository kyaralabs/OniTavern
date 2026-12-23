<script lang="ts">
    import FileText from '@lucide/svelte/icons/file-text';
    import Image from '@lucide/svelte/icons/image';
    import X from '@lucide/svelte/icons/x';

    import type { messageAttachments } from './attachments.ts';
    let {
        files = $bindable(),
        disabled,
        existing,
        removed = $bindable([]),
    }: {
        existing?: ReturnType<typeof messageAttachments>;
        removed?: number[];
        files: File[];
        disabled: boolean;
    } = $props();
    const saved = $derived(
        existing
            ? [
                  ...existing.files.map((file) => ({ name: file.name, type: 'text/plain' })),
                  ...existing.media.map((item) => ({ name: item.title || 'Attached image', type: 'image/' })),
              ]
            : [],
    );
    function remove(index: number) {
        if (index < saved.length) removed = [...removed, index];
        else files = files.filter((_, n) => n !== index - saved.length);
    }
</script>

{#if files.length || saved.length > removed.length}
    <div class="mb-1.5 flex flex-wrap gap-1.5">
        {#each [...saved, ...files] as file, i (i)}
            {#if !removed.includes(i)}
                <button
                    type="button"
                    class="flex min-h-10 max-w-full items-center gap-2 rounded-lg border border-edge bg-ink/5 px-2.5 text-sm hover:bg-ink/10 sm:min-h-8"
                    {disabled}
                    title={'Remove ' + file.name}
                    aria-label={'Remove ' + file.name}
                    onclick={() => remove(i)}
                >
                    {#if file.type.startsWith('image/')}
                        <Image class="shrink-0 text-accent" size={16} />
                    {:else}
                        <FileText class="shrink-0 text-accent" size={16} />
                    {/if}
                    <span class="truncate">{file.name}</span>
                    <X size={15} class="shrink-0 text-soft" />
                </button>
            {/if}
        {/each}
    </div>
{/if}
