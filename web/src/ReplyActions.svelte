<script lang="ts">
    import Zap from '@lucide/svelte/icons/zap';
    import Paperclip from '@lucide/svelte/icons/paperclip';
    import Plus from '@lucide/svelte/icons/plus';
    import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
    import StepForward from '@lucide/svelte/icons/step-forward';
    import UserRoundPen from '@lucide/svelte/icons/user-round-pen';
    import { DropdownMenu } from 'bits-ui';
    import type { GenerationType } from './solo-prompt.ts';

    const item =
        'flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2.5 data-highlighted:bg-ink/8 data-disabled:cursor-default data-disabled:opacity-50';
    let {
        disabled,
        members,
        canContinue,
        hasDraft,
        replace,
        generate,
        attach,
        openQuickReplies,
    }: {
        disabled: boolean;
        members?: { name: string; avatar: string }[];
        canContinue: boolean;
        hasDraft: boolean;
        replace: string | undefined;
        generate: (type: GenerationType, avatar?: string) => void;
        attach: () => void;
        openQuickReplies?: () => void;
    } = $props();
</script>

<DropdownMenu.Root>
    <DropdownMenu.Trigger
        type="button"
        aria-label="Add files or run reply actions"
        title="Add files or run reply actions"
        {disabled}
        class="drawer-action shrink-0 sm:my-[3px]"
    >
        <Plus size={20} />
    </DropdownMenu.Trigger>
    <DropdownMenu.Portal>
        <DropdownMenu.Content
            side="top"
            align="start"
            sideOffset={10}
            collisionPadding={8}
            class="z-50 max-h-(--bits-dropdown-menu-content-available-height) w-64 overflow-y-auto rounded-xl border border-edge bg-glass p-1.5 text-sm shadow-xl backdrop-blur-xl"
        >
            <DropdownMenu.Item class={item} onSelect={attach}><Paperclip size={17} /> Attach a file</DropdownMenu.Item>
            {#if openQuickReplies}
                <DropdownMenu.Item class={item} onSelect={openQuickReplies}>
                    <Zap size={17} /> Quick Replies
                </DropdownMenu.Item>
            {/if}
            <DropdownMenu.Separator class="my-1 border-b border-edge" />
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
            {#if members}
                <DropdownMenu.Separator class="my-1 border-b border-edge" />
                <div class="px-3 py-1 text-xs text-soft">Ask a member to reply</div>
                {#each members as member (member.avatar)}
                    <DropdownMenu.Item
                        class={item}
                        aria-label={'Ask ' + member.name}
                        onSelect={() => generate('normal', member.avatar)}
                    >
                        <span class="truncate">{member.name}</span>
                    </DropdownMenu.Item>
                {/each}
            {/if}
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
