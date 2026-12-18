/**
 * Upgrades the saved settings of built-in extensions that select a source, classifier or voice provider
 * OniTavern no longer supports.
 *
 * Each function changes the extension's saved settings in place and says what changed, so the extension
 * can save them and tell the user. This module has no imports, so it can be tested on its own.
 */

/**
 * Character Expressions classifier APIs, as saved in `extension_settings.expressions.api`.
 * 1 was the Extras API and 3 the WebLLM extension.
 */
const EXPRESSIONS_API = { local: 0, llm: 2, none: 99 };

/**
 * Moves the Character Expressions classifier off removed APIs.
 * @param {object} expressions `extension_settings.expressions`. Changed in place.
 * @returns {boolean} Whether anything changed.
 */
export function migrateExpressionsApi(expressions) {
    let changed = false;

    if (expressions.api === undefined) {
        expressions.api = EXPRESSIONS_API.none;
        changed = true;
    }

    // Before classifiers had names, a flag chose the local classifier.
    if (Object.hasOwn(expressions, 'local')) {
        if (expressions.local) {
            expressions.api = EXPRESSIONS_API.local;
        }

        delete expressions.local;
        changed = true;
    }

    // The Extras API (1) is no longer supported, and the WebLLM extension (3) no longer loads.
    if ([1, 3].includes(Number(expressions.api))) {
        expressions.api = EXPRESSIONS_API.local;
        changed = true;
    }

    return changed;
}

/**
 * Moves Image Captioning off removed sources.
 * @param {object} caption `extension_settings.caption`. Changed in place.
 */
export function migrateCaptionSource(caption) {
    // The legacy 'local' flag chose between the local pipeline and the Extras API, which is no longer supported
    if (caption.local !== undefined) {
        caption.source = 'local';
    }

    delete caption.local;

    if (!caption.source) {
        caption.source = 'local';
    }

    if (caption.source === 'openai') {
        caption.source = 'multimodal';
        caption.multimodal_api = 'openai';
        caption.multimodal_model = 'gpt-5.6-luna';
    }

    // AI Horde and the Extras API are no longer supported
    if (['horde', 'extras'].includes(caption.source)) {
        caption.source = 'local';
    }
}

/** Notices that {@link migrateVectorsSource} can ask the Vector Storage extension to show. */
export const VECTORS_NOTICE = {
    EXTRAS: 'extras',
    WEBLLM: 'webllm',
};

/**
 * Moves Vector Storage off removed vectorization sources and deletes settings that only they used.
 * @param {object} vectors `extension_settings.vectors`. Changed in place.
 * @returns {{ changed: boolean, notice: string | null }} Whether anything changed, and which notice to show, if any.
 */
export function migrateVectorsSource(vectors) {
    let changed = false;
    /** @type {string | null} */
    let notice = null;

    // The Extras API is no longer supported
    if (vectors.source === 'extras') {
        vectors.source = 'transformers';
        notice = VECTORS_NOTICE.EXTRAS;
        changed = true;
    }

    // The WebLLM extension no longer loads
    if (vectors.source === 'webllm') {
        vectors.source = 'transformers';
        notice = VECTORS_NOTICE.WEBLLM;
        changed = true;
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

/** Text to speech providers that are no longer supported. */
const REMOVED_TTS_PROVIDERS = ['Novel', 'Coqui', 'Edge'];

/**
 * Moves text to speech off removed providers, to the browser's own voices, and deletes their settings.
 * @param {object} tts `extension_settings.tts`. Changed in place.
 * @returns {{ changed: boolean, removedProvider: string | null }} Whether anything changed, and the removed provider that was selected, if any.
 */
export function migrateTtsProvider(tts) {
    let changed = false;
    /** @type {string | null} */
    let removedProvider = null;

    if (REMOVED_TTS_PROVIDERS.includes(tts.currentProvider)) {
        removedProvider = tts.currentProvider;
        tts.currentProvider = 'System';
        changed = true;
    }

    // The settings and voice maps of removed providers can no longer be used.
    for (const provider of REMOVED_TTS_PROVIDERS) {
        if (Object.hasOwn(tts, provider)) {
            delete tts[provider];
            changed = true;
        }
    }

    return { changed, removedProvider };
}
