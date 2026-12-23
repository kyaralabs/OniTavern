<script lang="ts">
    import MessageSquareMore from '@lucide/svelte/icons/message-square-more';
    import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
    import StepForward from '@lucide/svelte/icons/step-forward';
    import UserRoundPen from '@lucide/svelte/icons/user-round-pen';
    import { DropdownMenu } from 'bits-ui';
    import type { GenerationType } from './solo-prompt.ts';

    const item =
        'flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2.5 data-highlighted:bg-ink/8 data-disabled:cursor-default data-disabled:opacity-50';
    let {
        disabled,
        canContinue,
        hasDraft,
        replace,
        generate,
    }: {
        disabled: boolean;
        canContinue: boolean;
        hasDraft: boolean;
        replace: string | undefined;
        generate: (type: GenerationType) => void;
    } = $props();
</script>

<DropdownMenu.Root>
    <DropdownMenu.Trigger
        type="button"
        aria-label="Reply actions"
        title="Reply actions"
        {disabled}
        class="drawer-action shrink-0 sm:my-[3px]"
    >
        <MessageSquareMore size={20} />
    </DropdownMenu.Trigger>
    <DropdownMenu.Portal>
        <DropdownMenu.Content
            side="top"
            align="start"
            sideOffset={10}
            collisionPadding={8}
            class="z-50 max-h-(--bits-dropdown-menu-content-available-height) w-64 overflow-y-auto rounded-xl border border-edge bg-glass p-1.5 text-sm shadow-xl backdrop-blur-xl"
        >
            <DropdownMenu.Item
                class={item}
                aria-label="Regenerate"
                disabled={!replace}
                onSelect={() => generate('regenerate')}
            >
                <RotateCcw size={17} />
                <span>Regenerate<small>{replace ?? 'Cannot replace a hidden message'}</small></span>
            </DropdownMenu.Item>
            <DropdownMenu.Item
                class={item}
                aria-label="Continue"
                disabled={!canContinue}
                onSelect={() => generate('continue')}
            >
                <StepForward size={17} />
                <span>
                    Continue<small>
                        {!canContinue
                            ? 'Needs a visible message'
                            : hasDraft
                              ? 'Send and extend your draft'
                              : 'Extend the last message'}
                    </small>
                </span>
            </DropdownMenu.Item>
            <DropdownMenu.Item
                class={item}
                aria-label="Impersonate"
                disabled={hasDraft}
                onSelect={() => generate('impersonate')}
            >
                <UserRoundPen size={17} />
                <span>Impersonate<small>{hasDraft ? 'Clear your draft first' : 'Draft a reply as you'}</small></span>
            </DropdownMenu.Item>
        </DropdownMenu.Content>
    </DropdownMenu.Portal>
</DropdownMenu.Root>

<style>
    small {
        display: block;
        color: var(--SmartThemeEmColor);
        font-size: 12px;
    }
</style>
