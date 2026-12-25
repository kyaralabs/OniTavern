<script lang="ts">
    import ChevronDown from '@lucide/svelte/icons/chevron-down';
    import type { CardDraft } from './card-editor.ts';

    let { draft = $bindable() }: { draft: CardDraft } = $props();
    const id = $props.id();
    const area = 'field block h-auto resize-y py-2 text-base sm:h-auto sm:text-sm';
    const heading = 'flex min-h-11 cursor-pointer items-center justify-between gap-2 px-3 font-medium';
</script>

<details class="group rounded-xl border border-edge">
    <summary class={heading}>Advanced <ChevronDown size={16} class="text-soft group-open:rotate-180" /></summary>
    <div class="grid gap-4 border-t border-edge p-3">
        <label>Personality<textarea class={area} rows="3" bind:value={draft.personality}></textarea></label>
        <label>Scenario<textarea class={area} rows="3" bind:value={draft.scenario}></textarea></label>
        <label>
            Example dialogue
            <textarea
                data-markdown
                class={area}
                rows="5"
                placeholder="Start each example with &lt;START&gt; on its own line."
                bind:value={draft.mes_example}
            ></textarea>
        </label>
        <div class="grid gap-3 border-t border-edge pt-4">
            <label>
                Character note
                <textarea class={area} rows="3" bind:value={draft.depth_prompt_prompt}></textarea>
            </label>
            <div class="grid grid-cols-[minmax(5.5rem,1fr)_1.5fr] gap-3">
                <label class="min-w-0">
                    Depth
                    <input
                        type="number"
                        class="field text-base sm:text-sm"
                        min="0"
                        required
                        aria-describedby="{id}-depth"
                        bind:value={draft.depth_prompt_depth}
                    />
                </label>
                <div class="min-w-0">
                    <label for="{id}-role">Role</label>
                    <select id="{id}-role" class="field text-base sm:text-sm" bind:value={draft.depth_prompt_role}>
                        <option value="system">System</option>
                        <option value="user">User</option>
                        <option value="assistant">Assistant</option>
                    </select>
                </div>
            </div>
            <p id="{id}-depth" class="text-[13px] text-soft">
                Depth counts messages back from the end of the chat. Zero places the note last.
            </p>
        </div>
        <div>
            <div class="flex items-center justify-between">
                <label for="{id}-talk">Talkativeness</label>
                <span class="text-sm text-soft tabular-nums">{Math.round(draft.talkativeness * 100)}%</span>
            </div>
            <input
                id="{id}-talk"
                class="block h-11 w-full cursor-pointer accent-accent"
                type="range"
                min="0"
                max="1"
                step="0.01"
                aria-describedby="{id}-talk-help"
                bind:value={draft.talkativeness}
            />
            <p id="{id}-talk-help" class="text-[13px] text-soft">How often this character speaks in group chats.</p>
        </div>
        <div class="border-t border-edge pt-4">
            <h4 class="font-medium">Prompt overrides</h4>
            <p class="mt-1 text-[13px] text-soft">
                Leave these blank to use the defaults, or include <code>{'{{original}}'}</code> to build on them.
            </p>
        </div>
        <label>Main prompt<textarea class={area} rows="3" bind:value={draft.system_prompt}></textarea></label>
        <label>
            Post-history instructions
            <textarea class={area} rows="3" bind:value={draft.post_history_instructions}></textarea>
        </label>
    </div>
</details>

<details class="group rounded-xl border border-edge">
    <summary class={heading}>Publishing <ChevronDown size={16} class="text-soft group-open:rotate-180" /></summary>
    <div class="grid gap-4 border-t border-edge p-3">
        <div class="grid gap-3 sm:grid-cols-2">
            <label>Creator<textarea class={area} rows="2" bind:value={draft.creator}></textarea></label>
            <label>Version<textarea class={area} rows="2" bind:value={draft.character_version}></textarea></label>
        </div>
        <label>Creator notes<textarea class={area} rows="4" bind:value={draft.creator_notes}></textarea></label>
        <div>
            <label>
                Embedded tags
                <textarea
                    class={area}
                    rows="3"
                    aria-describedby="{id}-tags"
                    value={draft.tags.join('\n')}
                    oninput={(event) => {
                        const text = event.currentTarget.value;
                        draft.tags = text ? text.split('\n') : [];
                    }}
                ></textarea>
            </label>
            <p id="{id}-tags" class="mt-1.5 text-[13px] text-soft">
                One tag per line. These travel with the card and leave your library tags unchanged.
            </p>
        </div>
    </div>
</details>
