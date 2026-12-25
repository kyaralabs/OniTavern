<script lang="ts">
    import Check from '@lucide/svelte/icons/check';
    import LoaderCircle from '@lucide/svelte/icons/loader-circle';
    import { Dialog } from 'bits-ui';
    import { isFalseBoolean, isTrueBoolean } from '#shared/strings.js';
    import { dialogs, loaders, waitingForToast } from './command-dialogs.ts';
    import { string } from './fields.ts';

    // A wrapped command may need input before the loader can finish.
    const active = $derived(dialogs.size || waitingForToast.size ? [] : [...loaders.values()]);
    const blocking = $derived(active.some((loader) => loader.blocking));
    const titles = {
        input: 'Enter a response',
        popup: 'Message',
        buttons: 'Choose an option',
        'pick-icon': 'Choose an icon',
    };
</script>

{#snippet notices()}
    {#each active as loader (loader.id)}
        {#if loader.mode !== 'none'}
            <div
                class="flex items-center gap-3 rounded-xl border border-edge bg-glass p-3 text-sm shadow-lg backdrop-blur-md"
                data-loader-id={loader.id}
                data-slug={loader.slug}
            >
                <LoaderCircle size={18} class="shrink-0 motion-safe:animate-spin" />
                <div role="status" class="grow wrap-anywhere">
                    {#if loader.title}<strong class="block">{loader.title}</strong>{/if}
                    {loader.message}
                </div>
                {#if loader.mode === 'stoppable'}
                    <button
                        class="min-h-11 px-2 text-accent"
                        title={loader.stopTooltip}
                        onclick={() => loader.finish('stop')}
                    >
                        Stop
                    </button>
                {/if}
            </div>
        {/if}
    {/each}
{/snippet}

{#if blocking}
    <Dialog.Root
        open
        onOpenChange={(open) => {
            if (!open)
                void active
                    .filter((loader) => loader.blocking)
                    .at(-1)
                    ?.finish('stop');
        }}
    >
        <Dialog.Portal>
            <Dialog.Overlay class="fixed inset-0 z-20 bg-black/55" />
            <Dialog.Content
                class="fixed top-1/2 left-1/2 z-20 grid max-h-[85dvh] w-[min(22rem,92vw)] -translate-1/2 gap-2 overflow-auto"
                onInteractOutside={(event) => event.preventDefault()}
            >
                <Dialog.Title class="sr-only">Running command</Dialog.Title>
                {@render notices()}
                {#if active.every((loader) => loader.mode === 'none')}
                    <LoaderCircle class="mx-auto motion-safe:animate-spin" />
                {/if}
            </Dialog.Content>
        </Dialog.Portal>
    </Dialog.Root>
{:else if active.length}
    <div class="fixed right-3 bottom-3 z-20 grid max-h-[80dvh] w-[min(22rem,92vw)] gap-2 overflow-auto">
        {@render notices()}
    </div>
{/if}

{#each dialogs as dialog (dialog)}
    {const args = $derived(dialog.args)}
    {const input = $derived(dialog.kind === 'input')}
    {const popup = $derived(dialog.kind === 'popup')}
    {const multiple = $derived(dialog.multiple)}
    {const selected = $derived(dialog.selected)}
    <Dialog.Root
        open
        onOpenChange={(open) => {
            if (!open) dialog.close();
        }}
    >
        <Dialog.Portal>
            <Dialog.Overlay class="fixed inset-0 z-30 bg-black/55" />
            <Dialog.Content
                class={[
                    'fixed top-1/2 left-1/2 z-30 flex max-h-[90dvh] w-[92vw] -translate-1/2 flex-col gap-4 rounded-[15px] p-5 shadow-xl',
                    !isTrueBoolean(string(args.transparent)) && 'border border-edge bg-glass backdrop-blur-md',
                    isTrueBoolean(string(args.large)) && 'h-[85dvh]',
                    isTrueBoolean(string(args.wider))
                        ? 'max-w-6xl'
                        : isTrueBoolean(string(args.wide))
                          ? 'max-w-3xl'
                          : 'max-w-md',
                ]}
            >
                <Dialog.Title class="font-semibold">
                    {#if popup && args.header}
                        <!-- eslint-disable-next-line svelte/no-at-html-tags -- Header and body are sanitized in dialog-commands.ts. -->
                        {@html string(args.header)}
                    {:else}
                        {multiple ? 'Choose options' : titles[dialog.kind]}
                    {/if}
                </Dialog.Title>
                <div
                    class={[
                        '-m-1 grow p-1 text-sm wrap-anywhere',
                        isFalseBoolean(string(args.scroll)) ? 'overflow-hidden' : 'overflow-auto',
                    ]}
                    title={string(args.tooltip)}
                >
                    {#if dialog.text}
                        <!-- eslint-disable-next-line svelte/no-at-html-tags -- Sanitized in dialog-commands.ts. -->
                        <div class="message-text">{@html dialog.text}</div>
                    {/if}
                    {#if input}
                        <form
                            onsubmit={(event) => {
                                event.preventDefault();
                                dialog.close(String(new FormData(event.currentTarget).get('response')));
                            }}
                        >
                            <textarea
                                name="response"
                                class="mt-3 w-full rounded-lg border border-edge bg-ink/4 p-3 text-base"
                                aria-label="Response"
                                placeholder={string(args.placeholder)}
                                rows={Number(args.rows) || 4}
                                value={string(args.default)}
                                onkeydown={(event) => {
                                    if (
                                        dialog.submitOnEnter &&
                                        event.key === 'Enter' &&
                                        !event.isComposing &&
                                        !event.shiftKey &&
                                        !event.altKey &&
                                        (event.ctrlKey || event.currentTarget.rows === 1)
                                    ) {
                                        event.preventDefault();
                                        dialog.close(event.currentTarget.value);
                                    }
                                }}
                            ></textarea>
                            <div class="mt-3 flex justify-end gap-4">
                                <Dialog.Close>Cancel</Dialog.Close>
                                <button type="submit" class="primary">{string(args.okButton) || 'Ok'}</button>
                            </div>
                        </form>
                    {:else if dialog.icons}
                        {#await import('./CommandIcons.svelte')}
                            <p role="status">Loading icons…</p>
                        {:then picker}
                            <picker.default icons={dialog.icons} choose={dialog.close} />
                        {:catch}
                            <p role="alert">Could not load the icon picker. Reload and try again.</p>
                        {/await}
                    {:else if dialog.buttons}
                        <div class="mt-3 grid gap-2">
                            {#each dialog.buttons as button, i (i)}
                                <button
                                    class={[
                                        'flex min-h-11 items-center gap-3 rounded-lg border px-3 text-left hover:bg-ink/6',
                                        selected.has(i) ? 'border-accent bg-accent/10' : 'border-edge',
                                    ]}
                                    aria-pressed={multiple ? selected.has(i) : undefined}
                                    title={button.tooltip}
                                    onclick={() => {
                                        if (!multiple) dialog.close(button.text);
                                        else if (selected.has(i)) selected.delete(i);
                                        else selected.add(i);
                                    }}
                                >
                                    {#if button.icon}<i class={['fa-solid', button.icon]} aria-hidden="true"></i>{/if}
                                    {button.text}
                                    {#if selected.has(i)}<Check size={18} class="ml-auto text-accent" />{/if}
                                </button>
                            {/each}
                        </div>
                    {/if}
                </div>
                {#if !input}
                    <div class="flex flex-wrap justify-end gap-4">
                        {#if popup}
                            {#if args.cancelButton}
                                <button onclick={() => dialog.close('0')}>{string(args.cancelButton)}</button>
                            {/if}
                            <button class="primary" onclick={() => dialog.close('1')}>
                                {string(args.okButton) || 'OK'}
                            </button>
                        {:else}
                            <Dialog.Close>Cancel</Dialog.Close>
                            {#if dialog.icons}
                                <button class="primary" onclick={() => dialog.close('')}>No Icon</button>
                            {:else if multiple}
                                <button
                                    class="primary"
                                    onclick={() =>
                                        dialog.close(JSON.stringify([...selected].map((i) => dialog.buttons?.[i].text)))
                                    }
                                >
                                    Ok
                                </button>
                            {/if}
                        {/if}
                    </div>
                {/if}
            </Dialog.Content>
        </Dialog.Portal>
    </Dialog.Root>
{/each}
