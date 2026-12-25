<script lang="ts">
    import Check from '@lucide/svelte/icons/check';
    import { VList } from 'virtua/svelte';
    import { attachmentUrl } from './attachments.ts';
    import { backgroundTitle, thumbnail } from './backgrounds.ts';

    let {
        files,
        columns,
        custom,
        animated,
        animation,
        manage,
        selected,
        pick,
    }: {
        files: string[];
        columns: number;
        custom: boolean;
        animated: Set<string>;
        animation: boolean;
        manage: boolean;
        selected: string[];
        pick: (file: string, shift: boolean) => void;
    } = $props();

    const rows = $derived(
        Array.from({ length: Math.ceil(files.length / columns) }, (_, i) =>
            files.slice(i * columns, (i + 1) * columns),
        ),
    );

    // The thumbnail endpoint returns the original animation. Draw a still only
    // for the visible tiles when animated previews are switched off.
    function still(canvas: HTMLCanvasElement, src: string) {
        const image = new Image();
        image.onload = () => {
            canvas.width = 160;
            canvas.height = Math.max(1, Math.round((160 * image.height) / image.width));
            canvas.getContext('2d')?.drawImage(image, 0, 0, canvas.width, canvas.height);
        };
        image.src = src;
        return () => {
            image.onload = null;
        };
    }
</script>

<VList data={rows} style="height: min(41dvh, 23rem)" class="overscroll-contain">
    {#snippet children(row)}
        <div
            class="grid gap-1.5 px-0.5 pt-0.5 pb-2"
            style:grid-template-columns={'repeat(' + columns + ',minmax(0,1fr))'}
        >
            {#each row as file (file)}
                {const source = $derived(custom ? attachmentUrl(file) : thumbnail(file))}
                {const moving = $derived(custom ? /\.(gif|apng|webp)$/i.test(file) : animated.has(file))}
                {const checked = $derived(selected.includes(file))}
                <button
                    class="group relative min-w-0 overflow-hidden rounded-lg bg-ink/5 text-left hover:bg-ink/10 focus-visible:-outline-offset-2 aria-pressed:ring-2 aria-pressed:ring-accent"
                    aria-label={(manage ? 'Select ' : 'Use ') + file}
                    aria-pressed={checked}
                    title={file}
                    onclick={(event) => pick(file, event.shiftKey)}
                >
                    {#if source && moving && !animation}
                        <canvas
                            aria-hidden="true"
                            {@attach (node) => still(node, source)}
                            class="aspect-video min-h-11 w-full object-cover"
                        ></canvas>
                    {:else}
                        <img alt="" src={source} class="aspect-video min-h-11 w-full object-cover" />
                    {/if}
                    <span class="block truncate px-1.5 py-1 text-[12px]">{backgroundTitle(file)}</span>
                    {#if checked || manage}
                        <span
                            class={[
                                'absolute top-1 right-1 grid size-5 place-items-center rounded-full',
                                checked ? 'bg-accent text-glass' : 'border border-white/80 bg-black/50',
                            ]}
                        >
                            {#if checked}<Check size={14} strokeWidth={3} />{/if}
                        </span>
                    {/if}
                </button>
            {/each}
        </div>
    {/snippet}
</VList>
