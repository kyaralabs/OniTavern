import * as z from 'zod/mini';
import { character_names_behavior } from '#shared/chat-completion-history.js';
import { custom_prompt_post_processing_types, default_settings } from '#shared/generation-parameters.js';
import { promptManagerDefaultPromptOrder } from '#shared/prompt-defaults.js';
import { migratePromptFields } from '#shared/settings.js';
import { createRegexEngine } from '#shared/regex.js';
import type { PromptSettings } from '#shared/chat-completion-prompts.js';
import type { Settings } from '../../shared/contracts/settings.ts';
import { api } from './api.ts';
import type { ChatRows } from './chat.ts';

export type Fields = Record<string, unknown>;
export function fields(value: unknown): Fields {
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Fields) : {};
}

export function string(value: unknown) {
    return typeof value === 'string' ? value : '';
}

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
function completionSettings(saved: Fields) {
    const source = structuredClone(saved);
    migratePromptFields(source, default_settings.prompts);
    if (source.names_in_completion === true) source.names_behavior = character_names_behavior.COMPLETION;
    if (source.custom_prompt_post_processing === custom_prompt_post_processing_types.CLAUDE) {
        source.custom_prompt_post_processing = custom_prompt_post_processing_types.MERGE;
    }
    const settings = structuredClone(default_settings);
    for (const key of Object.keys(settings)) {
        if (source[key] != null) Object.assign(settings, { [key]: source[key] });
    }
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
    return { settings, active };
}

export async function soloChat(
    avatar: string,
    saved: Settings,
    metadata: Fields,
    messages: ChatRows,
    signal: AbortSignal,
) {
    const source = saved.oai_settings ?? saved;
    if (
        saved.main_api !== 'openai' ||
        source.chat_completion_source !== 'custom' ||
        !source.custom_model?.trim() ||
        !source.custom_url ||
        !URL.canParse(source.custom_url)
    ) {
        throw new Error('Save a Custom connection with a model to send messages here.');
    }
    const solo = await loadSolo(avatar, saved, metadata, signal);
    const { settings, power, note, card, userAvatar } = solo;
    const auto = fields(power.auto_continue);
    const extensions = fields(saved.extension_settings);
    const disabled = list(extensions.disabledExtensions);
    const world = fields(fields(saved.world_info_settings ?? saved).world_info);
    const vectors = fields(extensions.vectors);
    const filename = avatar.replace(/\.png$/, '');
    const persona = metadata.persona || power.default_persona;
    const connected = Object.values(fields(power.persona_descriptions)).some((description) =>
        list(fields(description).connections).some((link) => fields(link).id === avatar),
    );

    // Refuse the whole turn before editing the log if the active configuration
    // needs a prompt source or an automatic action we cannot yet run.
    if (
        metadata.world_info ||
        power.persona_description_lorebook ||
        list(world.globalSelect).length ||
        list(world.charLore).some((entry) => fields(entry).name === filename && list(fields(entry).extraBooks).length)
    ) {
        notSupported('World Info');
    }
    if ((persona && persona !== userAvatar) || connected || power.persona_auto_lock) {
        notSupported('persona switching');
    }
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
    if (
        messages.some((row) => {
            const extra = fields(row.extra);
            return (
                typeof row.mes !== 'string' ||
                extra.image ||
                extra.file ||
                list(extra.media).length ||
                list(extra.files).length ||
                extra.memory ||
                list(extra.tool_invocations).length ||
                list(extra.swipe_tool_calls).length
            );
        })
    )
        notSupported('chats with attachments, summaries or tool calls');

    if (card.data.extensions?.world) notSupported('character lorebooks');
    if (list(note.chara).some((entry) => fields(entry).useChara && fields(entry).name === filename)) {
        notSupported('character-specific Author’s Notes');
    }
    return solo;
}

// Greetings use the card and the same regex and macro settings even without a connection.
export async function loadSolo(avatar: string, saved: Settings, metadata: Fields, signal?: AbortSignal) {
    const card = await api('POST /api/characters/get', { body: { avatar_url: avatar }, signal });
    if (!('avatar' in card)) notSupported('unreadable characters');
    const { settings, active } = completionSettings(saved.oai_settings ?? saved);
    const power = saved.power_user ?? {};
    const extensions = fields(saved.extension_settings);
    const disabled = list(extensions.disabledExtensions);
    const note = fields(extensions.note);
    const name1 = string(saved.username) || 'User';
    const userAvatar = string(saved.user_avatar);
    const globalScripts = scripts.safeParse(disabled.includes('regex') ? [] : (extensions.regex ?? []));
    if (!globalScripts.success) notSupported('these regex settings');
    const regex = createRegexEngine({
        isDisabled: () => disabled.includes('regex'),
        getGlobalScripts: () => globalScripts.data,
        getScopedScripts: () => card.data.extensions?.regex_scripts,
        getPresetScripts: () => fields(settings.extensions).regex_scripts,
        isScopedAllowed: () => list(extensions.character_allowed_regex).includes(avatar),
        isPresetAllowed: () =>
            list(fields(extensions.preset_allowed_regex).openai).includes(settings.preset_settings_openai),
    });
    const globals = fields(fields(extensions.variables).global);
    return { settings, active, power, note, card, globals, regex, metadata, name1, name2: card.name, userAvatar };
}
export type Solo = Awaited<ReturnType<typeof loadSolo>>;
