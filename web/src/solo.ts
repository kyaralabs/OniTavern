import * as z from 'zod/mini';
import { needsModelStatus, selectedModel, type ProviderModel } from '#shared/chat-completion-models.js';
import { migrateChatCompletionSettings } from '#shared/chat-completion-presets.js';
import { default_settings } from '#shared/generation-parameters.js';
import { contextSliderMaximum, temperatureMaximum } from '#shared/model-limits.js';
import { promptManagerDefaultPromptOrder } from '#shared/prompt-defaults.js';
import { migratePromptFields } from '#shared/settings.js';
import { createRegexEngine } from '#shared/regex.js';
import type { PromptSettings } from '#shared/chat-completion-prompts.js';
import type { Settings } from '../../shared/contracts/settings.ts';
import { getCharacter, type Character } from './characters.ts';
import { fields, string, type Fields } from './fields.ts';
import type { Group } from './groups.ts';
import { connectionProblem, resolveProvider } from './providers.ts';

export { fields, string, type Fields };
export type GroupContext = { group: Group; members: Character[] };

function list(value: unknown): unknown[] {
    return Array.isArray(value) ? value : [];
}

function notSupported(feature: string): never {
    throw new Error('Use the current interface for ' + feature + '.');
}

const scripts = z.array(
    z.looseObject({
        id: z.string(),
        scriptName: z.string(),
        findRegex: z.string(),
        replaceString: z.string(),
        trimStrings: z.array(z.string()),
        placement: z.array(z.number()),
        disabled: z.boolean(),
        markdownOnly: z.boolean(),
        promptOnly: z.boolean(),
        runOnEdit: z.boolean(),
        substituteRegex: z.number(),
        minDepth: z.nullable(z.number()),
        maxDepth: z.nullable(z.number()),
    }),
);

// A preset stores the user's choices before model-specific limits and
// missing prompt slots are applied to a request.
export function writingSettings(saved: Settings) {
    const source = structuredClone(resolveProvider(saved));
    migratePromptFields(source, default_settings.prompts);
    migrateChatCompletionSettings(source);
    const settings = structuredClone(default_settings);
    for (const key of Object.keys(settings)) {
        if (source[key] != null) Object.assign(settings, { [key]: source[key] });
    }

    return settings;
}

export const promptOrderId = 100001;

export function completionSettings(saved: Settings, data: ProviderModel[] | null) {
    const settings = writingSettings(saved);
    // The current page clamps the sliders when a model is applied. Before a live
    // list arrives, keep the configured context for models with provisional limits.
    const provider = settings.chat_completion_source;
    const id = selectedModel(settings);
    const models = data ?? [];
    if (data !== null || !needsModelStatus(provider, id)) {
        const model = models.find((item) => item.id === id);
        const max = contextSliderMaximum(provider, id, model, settings, models);
        settings.openai_max_context = Math.min(max, settings.openai_max_context);
    }
    settings.openai_max_context = Math.max(512, Math.round(settings.openai_max_context));
    const slider = (value: number, min: number, max: number) =>
        Math.min(max, Math.max(min, Math.round(value * 100) / 100));
    settings.temp_openai = slider(settings.temp_openai, 0, temperatureMaximum(provider, id, models));
    const cohere = provider === 'cohere';
    settings.pres_pen_openai = slider(settings.pres_pen_openai, cohere ? 0 : -2, cohere ? 1 : 2);
    settings.freq_pen_openai = slider(settings.freq_pen_openai, cohere ? 0 : -2, cohere ? 1 : 2);
    const active = { id: promptOrderId };
    const orders: PromptSettings['prompt_order'] = settings.prompt_order;
    const order = orders.find((item) => String(item.character_id) === String(active.id));
    // An explicit empty order is still the first match used by CompletionPrompts.
    if (!order) {
        orders.push({ character_id: active.id, order: structuredClone(promptManagerDefaultPromptOrder) });
    }
    for (const prompt of default_settings.prompts) {
        if (!settings.prompts.some((item) => item.identifier === prompt.identifier)) {
            settings.prompts.push(structuredClone(prompt));
        }
    }
    const extensions = fields(saved.extension_settings);
    return {
        settings,
        active,
        models,
        power: saved.power_user ?? {},
        name1: string(saved.username) || 'User',
        disabledExtensions: list(extensions.disabledExtensions),
        note: fields(extensions.note),
        globals: fields(fields(extensions.variables).global),
    };
}

export async function soloChat(
    speaker: string | Character,
    saved: Settings,
    metadata: Fields,
    signal: AbortSignal,
    groupContext: GroupContext | undefined,
    models: ProviderModel[] | null,
) {
    // Empty groups still need a command context for /member-add.
    if (groupContext && !groupContext.members.length)
        throw new Error('Add a character to this group to start chatting.');
    const problem = connectionProblem(saved);
    if (problem) throw new Error(problem);
    const solo = await loadSolo(speaker, saved, metadata, signal, groupContext, models);
    const { settings, power } = solo;
    const auto = fields(power.auto_continue);
    const extensions = fields(saved.extension_settings);
    const disabled = list(extensions.disabledExtensions);
    const vectors = fields(extensions.vectors);

    // Refuse the whole turn before editing the log if the active configuration
    // needs a prompt source or an automatic action we cannot yet run.
    if (
        (auto.enabled && auto.allow_chat_completions && Number(auto.target_length ?? 400) > 0) ||
        (power.auto_swipe &&
            (Number(power.auto_swipe_minimum_length) > 0 ||
                (list(power.auto_swipe_blacklist).length && (power.auto_swipe_blacklist_threshold ?? 2)))) ||
        fields(extensions.quickReplyV2).isEnabled ||
        vectors.enabled_chats ||
        vectors.enabled_files ||
        vectors.enabled_world_info ||
        (settings.function_calling && !disabled.includes('stable-diffusion') && fields(extensions.sd).function_tool) ||
        settings.request_images
    ) {
        notSupported('automatic actions, tools or image generation');
    }

    return solo;
}

function temporaryAssistant(): Character {
    return {
        name: 'Assistant',
        avatar: '',
        date_added: 0,
        description: '',
        personality: '',
        scenario: '',
        first_mes: '',
        mes_example: '',
        data: {},
    };
}

// Scripts need the speaker and macro inputs even when generation cannot run.
export async function loadMacroContext(
    speaker: string | Character,
    saved: Settings,
    metadata: Fields,
    signal?: AbortSignal,
    groupContext?: GroupContext,
    models: ProviderModel[] | null = null,
) {
    // A user-only group turn has no speaker. Keep a card for the shared turn shape,
    // but do not expose its name, macros, or scoped scripts to the user's message.
    const hasSpeaker = !groupContext || !!speaker;
    // /gen can explicitly ask a character outside the group without changing the roster.
    const card =
        typeof speaker !== 'string'
            ? speaker
            : !speaker
              ? (groupContext?.members[0] ?? temporaryAssistant())
              : groupContext
                ? groupContext.members.find((member) => member.avatar === speaker)
                : await getCharacter(speaker, signal);
    if (!card) throw new Error('Could not find this group member.');
    return {
        ...completionSettings(saved, models),
        card,
        metadata,
        name2: hasSpeaker ? card.name : '',
        hasSpeaker,
        userAvatar: string(saved.user_avatar),
        groupContext,
    };
}
export type MacroContext = Awaited<ReturnType<typeof loadMacroContext>>;

export async function loadSolo(...args: Parameters<typeof loadMacroContext>) {
    const context = await loadMacroContext(...args);
    return { ...context, regex: chatRegex(context, args[1]) };
}

export function chatRegex(context: MacroContext, saved: Settings) {
    const { settings, card, hasSpeaker } = context;
    const extensions = fields(saved.extension_settings);
    const disabled = list(extensions.disabledExtensions);
    const globalScripts = scripts.safeParse(disabled.includes('regex') ? [] : (extensions.regex ?? []));
    if (!globalScripts.success) notSupported('these regex settings');
    return createRegexEngine({
        isDisabled: () => disabled.includes('regex'),
        getGlobalScripts: () => globalScripts.data,
        getScopedScripts: () => card.data.extensions?.regex_scripts,
        getPresetScripts: () => fields(settings.extensions).regex_scripts,
        isScopedAllowed: () => hasSpeaker && list(extensions.character_allowed_regex).includes(card.avatar),
        isPresetAllowed: () =>
            list(fields(extensions.preset_allowed_regex).openai).includes(settings.preset_settings_openai),
    });
}
export type Solo = Awaited<ReturnType<typeof loadSolo>>;
