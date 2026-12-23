import { toast } from 'svelte-sonner';
import { substituteParams } from '#shared/macros/macro-system.js';
import { extension_prompt_roles } from '#shared/prompt-constants.js';
import { regex_placement } from '#shared/regex.js';
import { activateWorldInfo, type WIGlobalScanData } from '#shared/world-info-activation.js';
import { loadWorldInfoEntries, world_info_insertion_strategy } from '#shared/world-info-entries.js';
import type { Settings } from '../../shared/contracts/settings.ts';
import { api } from './api.ts';
import type { injections } from './injections.ts';
import { fields, string, type Solo } from './solo.ts';

function names(value: unknown): string[] {
    return Array.isArray(value) ? value.filter((name) => typeof name === 'string') : [];
}

export async function loadLore(
    { card, metadata, power }: Solo,
    saved: Settings,
    worldNames: string[],
    signal: AbortSignal,
) {
    const source = fields(saved.world_info_settings ?? saved);
    const links = fields(source.world_info);
    const character = card.avatar.replace(/\.png$/, '');
    const budget = Number(source.world_info_budget ?? 25);
    const selected = names(links.globalSelect);
    const entries = await loadWorldInfoEntries({
        global: selected.filter((name) => worldNames.includes(name)),
        character: { name: card.name, data: { extensions: { world: string(card.data.extensions?.world) } } },
        charLore: Array.isArray(links.charLore)
            ? links.charLore.map((item) => ({
                  name: string(fields(item).name),
                  extraBooks: names(fields(item).extraBooks),
              }))
            : [],
        chat: string(metadata.world_info),
        persona: string(power.persona_description_lorebook),
        strategy: Number(source.world_info_character_strategy ?? world_info_insertion_strategy.character_first),
        getCharaFilename: () => character,
        async load(name) {
            const book = await api('POST /api/worldinfo/get', { body: { name }, signal }).catch(() => null);
            signal.throwIfAborted();
            if (!book) throw new Error('Could not read lorebook ' + name + '.');
            return book;
        },
        onLoaded: () => {},
    });
    return {
        entries,
        character,
        // Opening a character gives it an empty tag list even if it has no saved map entry.
        tags: names(fields(saved.tag_map)[card.avatar]),
        includeNames: Boolean(source.world_info_include_names ?? true),
        settings: {
            depth: Number(source.world_info_depth ?? 2),
            minActivations: Number(source.world_info_min_activations ?? 0),
            minActivationsDepthMax: Number(source.world_info_min_activations_depth_max ?? 0),
            budget: budget > 100 ? 25 : budget,
            budgetCap: Number(source.world_info_budget_cap ?? 0),
            maxRecursionSteps: Number(source.world_info_max_recursion_steps ?? 0),
            recursive: Boolean(source.world_info_recursive),
            overflowAlert: Boolean(source.world_info_overflow_alert),
            caseSensitive: Boolean(source.world_info_case_sensitive),
            wholeWords: Boolean(source.world_info_match_whole_words),
            groupScoring: Boolean(source.world_info_use_group_scoring),
        },
    };
}

export type Lore = Awaited<ReturnType<typeof loadLore>>;

export function scanLore(
    lore: Lore,
    solo: Solo,
    prompts: ReturnType<typeof injections>,
    getTokenCount: (text: string) => number,
) {
    return (chat: string[], maxContext: number, isDryRun: boolean, globalScanData: WIGlobalScanData) =>
        activateWorldInfo({
            chat,
            maxContext,
            isDryRun,
            globalScanData,
            settings: lore.settings,
            getSortedEntries: async () => lore.entries,
            getMetadata: () => solo.metadata,
            getScanContext: () => ({
                character: lore.character,
                tags: lore.tags,
                persona: solo.userAvatar,
                systemRole: extension_prompt_roles.SYSTEM,
                extensionPrompts: prompts.extensionPrompts,
                updateAuthorsNote: prompts.updateAuthorsNote,
            }),
            getExtensionPromptByName: prompts.getExtensionPromptByName,
            substituteParams,
            getTokenCount,
            applyRegex: (text, depth) =>
                solo.regex.getRegexedString(text, regex_placement.WORLD_INFO, {
                    depth: depth ?? undefined,
                    isPrompt: true,
                }),
            onOverflow: (count) => toast.warning('World Info budget reached after ' + count + ' entries.'),
            onScanDone: () => {},
            onActivated: () => {},
        });
}
