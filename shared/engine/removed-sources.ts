import type { LegacyExtensions, LegacySettings } from './settings.ts';

/**
 * Upgrades saved settings for features OniTavern no longer supports.
 *
 * Each function changes saved settings in place and says what changed, so the caller
 * can save them and tell the user. This module has no runtime imports, so it can be tested on its own.
 */

function dropFields(fields: [Record<string, unknown> | undefined, string][]) {
    let changed = false;
    for (const [section, key] of fields) {
        if (section && Object.hasOwn(section, key)) {
            delete section[key];
            changed = true;
        }
    }
    return changed;
}

/** Discard saved macro options before loading power user and account settings. */
export function migrateMacroSettings(settings: LegacySettings) {
    const powerUser = settings.power_user;
    const changed = dropFields([
        [powerUser, 'experimental_macro_engine'],
        [powerUser?.stscript?.parser?.flags, '2'], // REPLACE_GETVAR
        [settings.accountStorage, 'slash_command_experimental_engine_warning_shown'],
    ]);
    return { changed };
}

/**
 * Drop saved layouts before the browser applies power user settings.
 * @param settings Saved power_user settings, changed in place.
 */
export function migrateMovingUISettings(settings: Record<string, unknown>) {
    const notice = settings.movingUI === true;
    let changed = false;
    for (const key of ['movingUI', 'movingUIState', 'movingUIPreset']) {
        if (Object.hasOwn(settings, key)) {
            delete settings[key];
            changed = true;
        }
    }
    return { changed, notice };
}

/**
 * @param settings Saved extension settings, changed in place.
 * @returns Only a selected provider needs a notice.
 */
export function migrateSpeechRecognitionSettings(settings: LegacyExtensions): {
    changed: boolean;
    notice: boolean;
} {
    if (!Object.hasOwn(settings, 'speech_recognition')) {
        return { changed: false, notice: false };
    }

    const provider = settings.speech_recognition?.currentProvider;
    delete settings.speech_recognition;
    return { changed: true, notice: Boolean(provider && provider !== 'None') };
}

/** Retire the catalogue and its remembered URL confirmations before account storage loads. */
export function migrateAssetSettings(extensions: Record<string, unknown>, accountStorage: Record<string, unknown>) {
    let changed = false;
    if (Object.hasOwn(extensions, 'assets')) {
        delete extensions.assets;
        changed = true;
    }
    const disabled = extensions.disabledExtensions;
    if (Array.isArray(disabled) && disabled.includes('assets')) {
        extensions.disabledExtensions = disabled.filter((name) => name !== 'assets');
        changed = true;
    }
    for (const key of Object.keys(accountStorage)) {
        if (key.startsWith('Assets_SkipConfirm_')) {
            delete accountStorage[key];
            changed = true;
        }
    }
    return { changed };
}

/**
 * Retire Translate before loading any extensions, including ones the user has disabled.
 * @param settings Saved extension settings, changed in place.
 * @returns Only automatic translation needs a notice.
 */
export function migrateTranslationSettings(settings: LegacyExtensions): { changed: boolean; notice: boolean } {
    const notice = (['responses', 'inputs', 'both'] as readonly unknown[]).includes(settings.translate?.auto_mode);
    const changed = dropFields([
        [settings, 'translate'],
        [settings.expressions, 'translate'],
        [settings.tts, 'narrate_translated_only'],
        [settings.vectors, 'translate_files'],
    ]);

    return { changed, notice };
}

/** The Character Expressions classifier API that classifies nothing, as saved in `extension_settings.expressions.api`. */
const EXPRESSIONS_API_NONE = 99;

/**
 * Moves the Character Expressions classifier off removed APIs: the local classifier (0), the Extras API (1)
 * and the WebLLM extension (3). None of them has a replacement that runs without a paid or remote API,
 * so they switch to no classifier.
 * @param expressions `extension_settings.expressions`. Changed in place.
 * @returns Whether anything changed, and whether to tell the user that classification stopped.
 */
export function migrateExpressionsApi(expressions: Record<string, unknown>): { changed: boolean; notice: boolean } {
    let changed = false;
    let notice = false;

    if (expressions.api === undefined) {
        expressions.api = EXPRESSIONS_API_NONE;
        changed = true;
    }

    // Before classifiers had names, a flag chose the local classifier.
    if (Object.hasOwn(expressions, 'local')) {
        if (expressions.local) {
            expressions.api = 0;
        }

        delete expressions.local;
        changed = true;
    }

    // Saved as a number or a string. Compare exactly: Number('') and Number(null) are 0 too.
    if (([0, 1, 3, '0', '1', '3'] as readonly unknown[]).includes(expressions.api)) {
        expressions.api = EXPRESSIONS_API_NONE;
        changed = true;
        notice = true;
    }

    return { changed, notice };
}

/**
 * Moves Image Captioning off its removed sources. Captioning now always uses the API in `multimodal_api`, so the
 * `source` key is deleted. The local model, AI Horde and the Extras API have no replacement that runs without a
 * paid or remote API: they leave captioning without an API, and turn automatic captioning off.
 * @param caption `extension_settings.caption`. Changed in place.
 * @returns Whether anything changed, and whether to tell the user that the
 * source they used is gone.
 */
export function migrateCaptionSource(
    caption: Record<string, unknown>,
    {
        keepApi,
    }: {
        /** Keep the saved API even for a removed source, because Image Generation uses it
to caption portraits. */
        keepApi: boolean;
    },
): { changed: boolean; notice: boolean } {
    // The legacy 'local' flag chose between the local pipeline and the Extras API.
    if (Object.hasOwn(caption, 'local')) {
        caption.source = 'local';
        delete caption.local;
    }

    let changed = false;
    if (caption.multimodal_api === 'google' || caption.multimodal_api === 'vertexai') {
        const model = caption.multimodal_model;
        if (
            model === 'gemini-3.1-flash-lite-preview' ||
            model === 'gemini-3.1-flash-image-preview' ||
            model === 'gemini-3-pro-image-preview'
        ) {
            caption.multimodal_model = model.slice(0, -'-preview'.length);
            changed = true;
        }
    }
    if (!Object.hasOwn(caption, 'source')) {
        return { changed, notice: false };
    }

    let notice = false;

    if (caption.source === 'openai') {
        caption.multimodal_api = 'openai';
        caption.multimodal_model = 'gpt-5.6-luna';
    } else if (caption.source === 'multimodal') {
        // Captioning used OpenAI when no API was saved.
        caption.multimodal_api ||= 'openai';
    } else {
        notice = true;
        caption.auto_mode = false;
        // Portraits used OpenAI when no API was saved.
        caption.multimodal_api = keepApi ? caption.multimodal_api || 'openai' : '';
    }

    delete caption.source;
    return { changed: true, notice };
}

/** Vector Storage sources that are no longer supported: the local models (`transformers`, and `local` before it), the Extras API and the WebLLM extension. */
const REMOVED_VECTORS_SOURCES: readonly unknown[] = ['transformers', 'local', 'extras', 'webllm'];

/** The Vector Storage features that need a vectorization source. */
const VECTORS_FEATURES = ['enabled_chats', 'enabled_files', 'enabled_world_info'];

/**
 * Moves Vector Storage off removed vectorization sources and deletes settings that only they used. None of the
 * removed sources has a replacement that runs without a paid or remote API, so they leave Vector Storage without a
 * source and turn its features off: with a feature on, every message would fail to vectorize.
 * @param vectors `extension_settings.vectors`. Changed in place.
 * @returns Whether anything changed, and whether to tell the user that
 * features they used were turned off.
 */
export function migrateVectorsSource(vectors: Record<string, unknown>): { changed: boolean; notice: boolean } {
    let changed = false;
    let notice = false;

    // A missing source was the local model, the old default.
    if (vectors.source === undefined || REMOVED_VECTORS_SOURCES.includes(vectors.source)) {
        vectors.source = '';
        changed = true;

        for (const key of VECTORS_FEATURES) {
            if (vectors[key]) {
                vectors[key] = false;
                notice = true;
            }
        }
    }

    // The main API is the only summary source, and the WebLLM model is no longer used
    for (const key of ['summary_source', 'webllm_model']) {
        if (Object.hasOwn(vectors, key)) {
            delete vectors[key];
            changed = true;
        }
    }

    return { changed, notice };
}

// Older removals only show a notice if TTS was enabled or voices had been assigned.
const LEGACY_TTS_PROVIDERS = ['System', 'Kokoro', 'SpeechT5', 'Google Translate', 'Novel', 'Coqui', 'Edge'];
const REMOVED_TTS_PROVIDERS = [
    ...LEGACY_TTS_PROVIDERS,
    'AllTalk',
    'Azure',
    'Chatterbox',
    'Chutes',
    'CosyVoice (Unofficial)',
    'Electron Hub',
    'GSVI',
    'GPT-SoVITS-Adapter',
    'GPT-SoVITS-V2 (Unofficial)',
    'MiniMax',
    'Pollinations',
    'SBVits2',
    'Silero',
    'TTS WebUI',
    'VITS',
    'Volcengine',
    'XTTSv2',
];

/**
 * Removed providers whose settings are kept, unused: SpeechT5 keeps the speaker embeddings the user uploaded.
 */
const KEPT_TTS_SETTINGS = ['SpeechT5'];

/** Whether a saved voice map maps any voice. Voice maps are saved as objects, or as text in older settings. */
function hasVoices(voiceMap: unknown): boolean {
    if (typeof voiceMap === 'string') {
        return voiceMap.trim() !== '';
    }

    return !!voiceMap && typeof voiceMap === 'object' && Object.keys(voiceMap).length > 0;
}

/**
 * Moves text to speech off removed providers, to no provider, and deletes their settings.
 * @param tts `extension_settings.tts`. Changed in place.
 * @returns Whether anything changed, the
 * removed provider that was selected, if any, and whether to tell the user.
 */
export function migrateTtsProvider(tts: Record<string, unknown>): {
    changed: boolean;
    removedProvider: string | null;
    notice: boolean;
} {
    let changed = false;

    let removedProvider: string | null = null;
    let notice = false;

    if ((REMOVED_TTS_PROVIDERS as readonly unknown[]).includes(tts.currentProvider)) {
        removedProvider = tts.currentProvider as string;
        notice =
            !LEGACY_TTS_PROVIDERS.includes(removedProvider) ||
            !!tts.enabled ||
            hasVoices((tts[removedProvider] as { voiceMap?: unknown } | undefined)?.voiceMap);
        tts.currentProvider = '';
        changed = true;
    }

    // The settings and voice maps of removed providers can no longer be used.
    for (const provider of REMOVED_TTS_PROVIDERS) {
        if (Object.hasOwn(tts, provider) && !KEPT_TTS_SETTINGS.includes(provider)) {
            delete tts[provider];
            changed = true;
        }
    }

    return { changed, removedProvider, notice };
}

/** Strip retired Chat Completion settings from the active settings or a preset. */
export function removeLogitBias(settings: Record<string, unknown>) {
    const selected = settings.bias_preset_selected;
    const changed = Object.hasOwn(settings, 'bias_presets') || Object.hasOwn(settings, 'bias_preset_selected');
    delete settings.bias_presets;
    delete settings.bias_preset_selected;
    return { changed, notice: Boolean(selected && selected !== 'Default (none)') };
}

// These upgrades belong to their feature loaders. Don't rewrite idle settings on a chat save.

export function migrateExpressionSettings(expressions: Record<string, unknown>) {
    const result = migrateExpressionsApi(expressions);
    const defaults = {
        llmPrompt:
            'Ignore previous instructions. Classify the emotion of the last message. Output just one word, e.g. "joy" or "anger". Choose only one of the following labels: {{labels}}',
        allowMultiple: true,
        promptType: 'raw',
    };
    for (const [key, value] of Object.entries(defaults)) {
        if (expressions[key] === undefined) {
            expressions[key] = value;
            result.changed = true;
        }
    }
    if (expressions.showDefault && expressions.fallback_expression) {
        expressions.showDefault = false;
        result.changed = true;
    }
    return result;
}

export function restoreImageSeed(settings: Record<string, unknown>) {
    if (Number(settings.original_seed) >= 0) {
        settings.seed = settings.original_seed;
        delete settings.original_seed;
    }
}
