import { migrateRemovedApis } from './removed-apis.ts';
import {
    migrateAssetSettings,
    migrateMacroSettings,
    migrateMovingUISettings,
    migrateSpeechRecognitionSettings,
    migrateTranslationSettings,
    migrateTtsProvider,
    removeLogitBias,
} from './removed-sources.ts';

type Section = Record<string, unknown>;

// Pre-migration settings can be flat or nested. Leave fields outside the migrations opaque.
export type LegacyExtensions = Section & {
    sd?: Section;
    caption?: Section & { multimodal_api?: string };
    vectors?: Section & { source?: string };
    connectionManager?: Section & { profiles?: unknown };
    speech_recognition?: Section;
    translate?: Section;
    expressions?: Section;
    tts?: Section;
};
type Sections = { oai_settings: Section; world_info_settings: Section; background: Section };
export type LegacySettings = Section &
    Partial<Sections> & {
        power_user?: Section & { stscript?: { parser?: { flags?: Section } } };
        extension_settings?: LegacyExtensions;
        accountStorage?: Section;
        textgenerationwebui_settings?: Section & { openrouter_model?: string; server_urls?: Record<string, string> };
        kai_settings?: Section;
    };

export type Prompt = { identifier: string; content?: string };

/**
 * Upgrade legacy prompts in flat settings and in presets, which use the same fields.
 * @param defaultPrompts Includes main, nsfw and jailbreak.
 */
export function migratePromptFields(
    settings: Record<string, unknown> & { prompts?: Prompt[] },
    defaultPrompts: Prompt[],
) {
    let changed = false;
    for (const identifier of ['main', 'nsfw', 'jailbreak']) {
        const key = identifier + '_prompt';
        if (!settings[key]) continue;
        if (!settings.prompts?.length) settings.prompts = structuredClone(defaultPrompts);
        let prompt = settings.prompts.find((item) => item?.identifier === identifier);
        if (!prompt) {
            // A partially migrated preset can already have custom prompts but no slot for this field.
            const fallback = defaultPrompts.find((item) => item.identifier === identifier);
            prompt = structuredClone(fallback as Prompt);
            settings.prompts.push(prompt);
        }
        prompt.content = settings[key] as string;
        delete settings[key];
        changed = true;
    }
    return changed;
}

/**
 * Decode the server response and run migrations before the views apply their settings.
 * @param defaultPrompts Only the prompt editor can fill in missing prompt slots.
 */
export function readSettings(data: { settings: string; openai_settings: string[] }, defaultPrompts?: Prompt[]) {
    const settings: LegacySettings = JSON.parse(data.settings);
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
        const preset: Record<string, unknown> = JSON.parse(text);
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
 * @param current Sections rebuilt by the current interface, if any.
 */
export function serializeSettings(
    previous: (Section & { [K in keyof Sections]?: Section | null }) | undefined,
    current?: Section & Sections,
) {
    const saved = { ...previous, ...current };
    for (const key of retiredFields) delete saved[key];
    // A complete edited copy keeps its original layout. Introducing an empty
    // nested section here would hide all the flat fields on the next load.
    if (!current) return saved;
    for (const section of ['oai_settings', 'world_info_settings', 'background'] as const) {
        saved[section] = { ...previous?.[section], ...current[section] };
    }
    // Once a flat file has been migrated, keep only the nested copies of its recognized fields.
    for (const section of ['oai_settings', 'world_info_settings'] as const) {
        if (previous?.[section] == null) {
            for (const key of Object.keys(current[section])) delete saved[key];
        }
    }
    return saved;
}
