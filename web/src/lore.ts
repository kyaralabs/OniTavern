import { toast } from 'svelte-sonner';
import { substituteParams } from '#shared/macros/macro-system.js';
import { extension_prompt_roles } from '#shared/prompt-constants.js';
import { regex_placement } from '#shared/regex.js';
import { activateWorldInfo, type WIGlobalScanData } from '#shared/world-info-activation.js';
import { loadWorldInfoEntries } from '#shared/world-info-entries.js';
import type { Settings } from '../../shared/contracts/settings.ts';
import { api } from './api.ts';
import type { injections } from './injections.ts';
import { extraBooks, globalBooks, loreSettings, names } from './lore-settings.ts';
import { fields, string, type Solo } from './solo.ts';

export async function loadLore(
    { card, metadata, power }: Solo,
    saved: Settings,
    worldNames: string[],
    signal: AbortSignal,
) {
    const source = fields(saved.world_info_settings ?? saved);
    const character = card.avatar.replace(/\.png$/, '');
    const options = loreSettings(source);
    const selected = globalBooks(saved);
    const entries = await loadWorldInfoEntries({
        global: selected.filter((name) => worldNames.includes(name)),
        character: { name: card.name, data: { extensions: { world: string(card.data.extensions?.world) } } },
        charLore: [{ name: character, extraBooks: extraBooks(saved, card.avatar) }],
        chat: string(metadata.world_info),
        persona: string(power.persona_description_lorebook),
        strategy: options.world_info_character_strategy,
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
        forced: new Map<string, (typeof entries)[number]>(),
        character,
        // Opening a character gives it an empty tag list even if it has no saved map entry.
        tags: names(fields(saved.tag_map)[card.avatar]),
        includeNames: options.world_info_include_names,
        settings: {
            depth: options.world_info_depth,
            minActivations: options.world_info_min_activations,
            minActivationsDepthMax: options.world_info_min_activations_depth_max,
            budget: options.world_info_budget,
            budgetCap: options.world_info_budget_cap,
            maxRecursionSteps: options.world_info_max_recursion_steps,
            recursive: options.world_info_recursive,
            overflowAlert: options.world_info_overflow_alert,
            caseSensitive: options.world_info_case_sensitive,
            wholeWords: options.world_info_match_whole_words,
            groupScoring: options.world_info_use_group_scoring,
        },
    };
}

export type Lore = Awaited<ReturnType<typeof loadLore>>;

export function scanLore(
    lore: Lore,
    solo: Solo,
    prompts: ReturnType<typeof injections>,
    getTokenCount: (text: string) => number,
    activate?: (ids: string[]) => Promise<void>,
) {
    return (chat: string[], maxContext: number, isDryRun: boolean, globalScanData: WIGlobalScanData) =>
        activateWorldInfo({
            chat,
            maxContext,
            isDryRun,
            globalScanData,
            settings: lore.settings,
            forced: lore.forced,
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
            onActivated(entries) {
                const ids = entries
                    .map((entry) => fields(entry).automationId)
                    .filter((id): id is string => typeof id === 'string' && !!id);
                if (ids.length) return activate?.(ids);
            },
        });
}
