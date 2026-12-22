const DEFAULT_MODEL = 'gemini-3.8-flash-lite-tts';
const PREVIEW_MODEL = 'gemini-3.1-flash-tts-preview';

const replacements = new Map([
    ['gemini-2.5-flash-preview-tts', DEFAULT_MODEL],
    ['gemini-2.5-pro-preview-tts', 'gemini-3.8-flash-tts'],
    [PREVIEW_MODEL, DEFAULT_MODEL],
]);

/**
 * @param {string | null | undefined} api
 * @param {string | null | undefined} reverseProxy
 */
export function isGeminiDeveloperTts(api, reverseProxy) {
    return api !== 'vertexai' && !reverseProxy;
}

/**
 * Only the Gemini Developer API retired these IDs. Keep saved proxy and Vertex models intact.
 * @param {string | null | undefined} model
 * @param {string | null | undefined} api
 * @param {string | null | undefined} reverseProxy
 */
export function resolveGoogleTtsModel(model, api, reverseProxy) {
    if (!isGeminiDeveloperTts(api, reverseProxy)) return model || PREVIEW_MODEL;
    return model ? (replacements.get(model) ?? model) : DEFAULT_MODEL;
}
