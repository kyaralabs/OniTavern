<script lang="ts">
    import Paperclip from '@lucide/svelte/icons/paperclip';
    import type { Snippet } from 'svelte';

    let {
        files = $bindable(),
        error = $bindable(),
        checking = $bindable(),
        disabled,
        trigger,
    }: {
        files: File[];
        error: string;
        checking: boolean;
        disabled: boolean;
        trigger?: Snippet<[() => void]>;
    } = $props();
    let input: HTMLInputElement;

    export async function select(list: FileList) {
        if (checking || disabled || !list.length) return;
        const chosen = Array.from(list);
        checking = true;
        error = '';
        try {
            const { validateAttachment } = await import('./upload.ts');
            for (const file of chosen) await validateAttachment(file);
            files = [...files, ...chosen];
        } catch (cause) {
            error = cause instanceof Error ? cause.message : 'Could not attach the selected files.';
        } finally {
            checking = false;
        }
    }
</script>

<input
    hidden
    multiple
    type="file"
    aria-label="Attach images or files"
    bind:this={input}
    disabled={disabled || checking}
    onchange={() => {
        if (input.files) void select(input.files);
        input.value = '';
    }}
/>
{#if trigger}
    {@render trigger(() => input.click())}
{:else}
    <button
        type="button"
        class="drawer-action shrink-0 sm:my-[3px]"
        aria-label="Attach a file"
        title="Attach images or files"
        disabled={disabled || checking}
        onclick={() => input.click()}
    >
        <Paperclip size={19} />
    </button>
{/if}
