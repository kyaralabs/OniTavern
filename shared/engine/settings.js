import { migrateRemovedApis } from './removed-apis.js';
import {
    migrateAssetSettings,
    migrateMacroSettings,
    migrateMovingUISettings,
    migrateSpeechRecognitionSettings,
    migrateTranslationSettings,
    migrateTtsProvider,
    removeLogitBias,
} from './removed-sources.js';

/** @typedef {{ identifier: string, content?: string }} Prompt */

/**
 * Upgrade legacy prompts in flat settings and in presets, which use the same fields.
 * @param {Record<string, any> & { prompts?: Prompt[] }} settings
 * @param {Prompt[]} defaultPrompts Includes main, nsfw and jailbreak.
 */
export function migratePromptFields(settings, defaultPrompts) {
    let changed = false;
    for (const identifier of ['main', 'nsfw', 'jailbreak']) {
        const key = identifier + '_prompt';
        if (!settings[key]) continue;
        if (!settings.prompts?.length) settings.prompts = structuredClone(defaultPrompts);
        let prompt = settings.prompts.find((item) => item?.identifier === identifier);
        if (!prompt) {
            // A partially migrated preset can already have custom prompts but no slot for this field.
            const fallback = defaultPrompts.find((item) => item.identifier === identifier);
            prompt = structuredClone(/** @type {Prompt} */ (fallback));
            settings.prompts.push(prompt);
        }
        prompt.content = settings[key];
        delete settings[key];
        changed = true;
    }
    return changed;
}

/**
 * Decode the server response and run migrations before the views apply their settings.
 * @param {{settings: string, openai_settings: string[]}} data
 * @param {Prompt[]} [defaultPrompts] Only the prompt editor can fill in missing prompt slots.
 */
export function readSettings(data, defaultPrompts) {
    /** @type {Record<string, any>} */
    const settings = JSON.parse(data.settings);
    const api = migrateRemovedApis(settings);
    // A connection-only edit must leave legacy prompt text intact for the prompt editor.
    if (defaultPrompts) migratePromptFields(settings, defaultPrompts);
    // Older files kept these sections at the top level.
    const chatCompletion = settings.oai_settings ?? settings;
    const worldInfo = settings.world_info_settings ?? settings;
    const powerUser = settings.power_user ?? {};
    const extensions = settings.extension_settings ?? {};
    const hadPadding = Object.hasOwn(powerUser, 'token_padding');
    delete powerUser.token_padding;
    const bias = removeLogitBias(chatCompletion);
    const macros = migrateMacroSettings(settings);
    const layout = migrateMovingUISettings(powerUser);
    const tts = migrateTtsProvider(extensions.tts ?? {});
    const speech = migrateSpeechRecognitionSettings(extensions);
    const assets = migrateAssetSettings(extensions, settings.accountStorage ?? {});
    const translation = migrateTranslationSettings(extensions);
    const presets = data.openai_settings.map((text) => {
        /** @type {Record<string, unknown>} */
        const preset = JSON.parse(text);
        removeLogitBias(preset);
        return preset;
    });

    return {
        settings,
        chatCompletion,
        worldInfo,
        presets,
        swipes: settings.swipes === undefined || Boolean(settings.swipes),
        changed:
            hadPadding ||
            [api, bias, macros, layout, tts, speech, assets, translation].some((migration) => migration.changed),
        notices: {
            api: api.notices,
            bias: bias.notice,
            layout: layout.notice,
            tts,
            speech: speech.notice,
            translation: translation.notice,
        },
    };
}

// These fields used to disappear when the browser rebuilt settings.json from scratch.
// Some still supply values to the migrations above, so discard them only on save.
const retiredFields = [
    'amount_gen',
    'max_context',
    'textgenerationwebui_settings',
    'api_server_textgenerationwebui',
    'api_use_mancer_webui',
    'horde_settings',
    'kai_settings',
    'api_server',
    'preset_settings',
    'streaming_kobold',
    'nai_settings',
    'nai_preamble',
    'model_novel',
    'preset_settings_novel',
    'streaming_novel',
    'selected_button',
];

/**
 * Keep fields the browser doesn't edit. Only three views rebuild parts of a section.
 * Elsewhere replace the whole value so deleted tags, prompts and extension settings stay deleted.
 * @param {Record<string, any> | undefined} previous
 * @param {Record<string, any>} [current] Sections rebuilt by the current interface, if any.
 */
export function serializeSettings(previous, current) {
    const saved = { ...previous, ...current };
    for (const key of retiredFields) delete saved[key];
    // A complete edited copy keeps its original layout. Introducing an empty
    // nested section here would hide all the flat fields on the next load.
    if (!current) return saved;
    for (const section of ['oai_settings', 'world_info_settings', 'background']) {
        saved[section] = { ...previous?.[section], ...current[section] };
    }
    // Once a flat file has been migrated, keep only the nested copies of its recognized fields.
    for (const section of ['oai_settings', 'world_info_settings']) {
        if (previous?.[section] == null) {
            for (const key of Object.keys(current[section])) delete saved[key];
        }
    }
    return saved;
}
