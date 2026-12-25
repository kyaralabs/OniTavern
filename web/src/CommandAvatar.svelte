<script lang="ts">
    import { Dialog } from 'bits-ui';
    import { untrack } from 'svelte';

    let { image, crop, finish }: { image?: Blob; crop: boolean; finish: (value?: Blob) => void } = $props();
    let source = $state.raw(untrack(() => image));
    let canvas = $state<HTMLCanvasElement>();
    let x = $state(50);
    let y = $state(50);
    let zoom = $state(1);
    let failed = $state(false);
    let picture = $state.raw<ImageBitmap>();

    $effect(() => {
        if (!source) return;
        let active = true;
        let loaded: ImageBitmap | undefined;
        createImageBitmap(source).then(
            (bitmap) => {
                if (active) picture = loaded = bitmap;
                else bitmap.close();
            },
            () => {
                if (active) failed = true;
            },
        );
        return () => {
            active = false;
            loaded?.close();
        };
    });
    $effect(() => {
        if (!picture || !canvas) return;
        const width = Math.min(picture.width, (picture.height * 2) / 3) / zoom;
        const height = width * 1.5;
        canvas.width = Math.max(1, Math.round(width));
        canvas.height = Math.max(1, Math.round(height));
        canvas
            .getContext('2d')
            ?.drawImage(
                picture,
                ((picture.width - width) * x) / 100,
                ((picture.height - height) * y) / 100,
                width,
                height,
                0,
                0,
                canvas.width,
                canvas.height,
            );
    });
</script>

<Dialog.Root
    open
    onOpenChange={(open) => {
        if (!open) finish();
    }}
>
    <Dialog.Portal>
        <Dialog.Overlay class="fixed inset-0 z-30 bg-black/55" />
        <Dialog.Content
            class="fixed top-1/2 left-1/2 z-30 flex max-h-[92dvh] w-[min(22rem,94vw)] -translate-1/2 flex-col gap-3 overflow-y-auto rounded-[15px] border border-edge bg-glass p-4 text-sm shadow-xl backdrop-blur-md"
        >
            <Dialog.Title class="font-semibold">{source ? 'Crop the portrait' : 'Choose a portrait'}</Dialog.Title>
            {#if !source}
                <input
                    aria-label="Portrait"
                    type="file"
                    accept="image/*"
                    onchange={(event) => {
                        const file = event.currentTarget.files?.[0];
                        if (crop) source = file;
                        else finish(file);
                    }}
                />
            {:else if failed}
                <p role="alert">Could not read the image.</p>
            {:else}
                <canvas
                    bind:this={canvas}
                    class="mx-auto aspect-[2/3] w-[min(24dvh,11rem)] shrink-0 rounded-lg"
                ></canvas>
                <label class="flex justify-between">
                    Zoom<input type="range" min="1" max="4" step="0.05" bind:value={zoom} />
                </label>
                <label class="flex justify-between">Horizontal<input type="range" bind:value={x} /></label>
                <label class="flex justify-between">Vertical<input type="range" bind:value={y} /></label>
            {/if}
            <div class="flex justify-end gap-4">
                <Dialog.Close>Cancel</Dialog.Close>
                {#if picture}
                    <button
                        class="primary"
                        onclick={() => canvas?.toBlob((blob) => finish(blob ?? undefined), 'image/jpeg')}
                    >
                        Use portrait
                    </button>
                {/if}
            </div>
        </Dialog.Content>
    </Dialog.Portal>
</Dialog.Root>
