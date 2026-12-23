import * as z from 'zod/mini';
import { character_names_behavior } from '#shared/chat-completion-history.js';
import { needsModelStatus, selectedModel, type ProviderModel } from '#shared/chat-completion-models.js';
import { custom_prompt_post_processing_types, default_settings } from '#shared/generation-parameters.js';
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

// Use the same defaults and global prompt order as Prompt Manager, without
// writing the filled-in values back into the user's preset or settings.
export function completionSettings(saved: Settings, data: ProviderModel[] | null) {
    const source = structuredClone(resolveProvider(saved));
    migratePromptFields(source, default_settings.prompts);
    if (source.names_in_completion === true) source.names_behavior = character_names_behavior.COMPLETION;
    if (typeof source.image_inlining === 'boolean') source.media_inlining = source.image_inlining;
    if (source.video_inlining === true || source.audio_inlining === true) source.media_inlining = true;
    if (source.claude_use_sysprompt === true || source.use_makersuite_sysprompt === true) source.use_sysprompt = true;
    if (source.custom_prompt_post_processing === custom_prompt_post_processing_types.CLAUDE) {
        source.custom_prompt_post_processing = custom_prompt_post_processing_types.MERGE;
    }
    const settings = structuredClone(default_settings);
    for (const key of Object.keys(settings)) {
        if (source[key] != null) Object.assign(settings, { [key]: source[key] });
    }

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
    const active = { id: 100001 };
    const orders: PromptSettings['prompt_order'] = settings.prompt_order;
    const order = orders.find((item) => Number(item.character_id) === active.id);
    if (!order?.order.length) {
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
        note: fields(extensions.note),
        globals: fields(fields(extensions.variables).global),
    };
}

export async function soloChat(
    avatar: string,
    saved: Settings,
    metadata: Fields,
    signal: AbortSignal,
    groupContext: GroupContext | undefined,
    models: ProviderModel[] | null,
) {
    const problem = connectionProblem(saved);
    if (problem) throw new Error(problem);
    const solo = await loadSolo(avatar, saved, metadata, signal, groupContext, models);
    const { settings, power } = solo;
    const auto = fields(power.auto_continue);
    const extensions = fields(saved.extension_settings);
    const disabled = list(extensions.disabledExtensions);
    const vectors = fields(extensions.vectors);

    // Refuse the whole turn before editing the log if the active configuration
    // needs a prompt source or an automatic action we cannot yet run.
    if (
        Object.keys(fields(metadata.script_injects)).length ||
        (auto.enabled && auto.allow_chat_completions && Number(auto.target_length ?? 400) > 0) ||
        (power.auto_swipe &&
            (Number(power.auto_swipe_minimum_length) > 0 ||
                (list(power.auto_swipe_blacklist).length && (power.auto_swipe_blacklist_threshold ?? 2)))) ||
        fields(extensions.quickReplyV2).isEnabled ||
        vectors.enabled_chats ||
        vectors.enabled_files ||
        vectors.enabled_world_info ||
        (settings.function_calling && !disabled.includes('stable-diffusion') && fields(extensions.sd).function_tool) ||
        settings.request_images ||
        settings.n > 1
    ) {
        notSupported('automatic actions, tools or multiple replies');
    }

    return solo;
}

// Greetings use the card and the same regex and macro settings even without a connection.
export async function loadSolo(
    avatar: string,
    saved: Settings,
    metadata: Fields,
    signal?: AbortSignal,
    groupContext?: GroupContext,
    models: ProviderModel[] | null = null,
) {
    // A user-only group turn has no speaker. Keep a card for the shared turn shape,
    // but do not expose its name, macros, or scoped scripts to the user's message.
    const hasSpeaker = !groupContext || !!avatar;
    const card = groupContext
        ? groupContext.members.find((member) => !hasSpeaker || member.avatar === avatar)
        : await getCharacter(avatar, signal);
    if (!card) throw new Error('Could not find this group member.');
    const completion = completionSettings(saved, models);
    const { settings } = completion;
    const extensions = fields(saved.extension_settings);
    const disabled = list(extensions.disabledExtensions);
    const userAvatar = string(saved.user_avatar);
    const globalScripts = scripts.safeParse(disabled.includes('regex') ? [] : (extensions.regex ?? []));
    if (!globalScripts.success) notSupported('these regex settings');
    const regex = createRegexEngine({
        isDisabled: () => disabled.includes('regex'),
        getGlobalScripts: () => globalScripts.data,
        getScopedScripts: () => card.data.extensions?.regex_scripts,
        getPresetScripts: () => fields(settings.extensions).regex_scripts,
        isScopedAllowed: () => hasSpeaker && list(extensions.character_allowed_regex).includes(avatar),
        isPresetAllowed: () =>
            list(fields(extensions.preset_allowed_regex).openai).includes(settings.preset_settings_openai),
    });
    return {
        ...completion,
        card,
        regex,
        metadata,
        name2: hasSpeaker ? card.name : '',
        hasSpeaker,
        userAvatar,
        groupContext,
    };
}
export type Solo = Awaited<ReturnType<typeof loadSolo>>;
