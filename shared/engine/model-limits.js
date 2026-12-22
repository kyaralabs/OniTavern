import { getChatCompletionModel } from './chat-completion-models.js';
import { chat_completion_sources } from './prompt-constants.js';

/** @typedef {import('./chat-completion-models.js').ProviderModel} ProviderModel */
/** @typedef {typeof import('./generation-parameters.js').default_settings} ChatCompletionSettings */

const max_2k = 2047;
export const max_4k = 4095;
const max_8k = 8191;
const max_16k = 16383;
const max_32k = 32767;
const max_64k = 65535;
const max_128k = 128 * 1000;
const max_200k = 200 * 1000;
const max_256k = 256 * 1000;
const max_400k = 400 * 1000;
const max_1mil = 1000 * 1000;
const max_1050k = 1050 * 1000;
const max_2mil = 2000 * 1000;
const unlocked_max = max_2mil;
const oai_max_temp = 2.0;
const claude_max_temp = 1.0;
const mistral_max_temp = 1.5;

/** @param {string} model */
function getClaudeMaximum(model) {
    if (/^claude-(sonnet-4-5|sonnet-4-6|sonnet-5|opus-4-6|opus-4-7|opus-4-8|opus-5|haiku-5|fable)/.test(model))
        return max_1mil;
    return /^claude-(3|opus|haiku|sonnet)/.test(model) ? max_200k : null;
}

/**
 * A slider's fallback or unlocked maximum is not a provider limit.
 * @param {import('./chat-completion-models.js').ModelSettings} oai_settings
 * @param {ProviderModel[]} model_list
 */
export function modelMaximum(oai_settings, model_list) {
    const model = getChatCompletionModel(oai_settings);
    if (!model) return null;
    const record = model_list.find((item) => item.id === model);
    const limit =
        record?.inputTokenLimit ??
        record?.context_length ??
        record?.max_context_length ??
        record?.context_window ??
        record?.info?.contextLength ??
        record?.tokens;
    if (Number(limit) > 0) return Number(limit);
    switch (oai_settings.chat_completion_source) {
        case chat_completion_sources.OPENAI:
        case chat_completion_sources.AZURE_OPENAI:
            return getMaxContextOpenAI(model);
        case chat_completion_sources.CLAUDE:
            return getClaudeMaximum(model);
        case chat_completion_sources.VERTEXAI:
        case chat_completion_sources.MAKERSUITE:
            return getGeminiMaxContext(model, model_list);
        default:
            return null;
    }
}

/**
 * Get the maximum context size for the OpenAI model
 * @param {string} value Model identifier
 * @returns {number|null} Maximum context size in tokens
 */
function getMaxContextOpenAI(value) {
    /** @type {[RegExp, number][]} */
    const contextMap = [
        [/^gpt-6(?:\.\d+)?-/, max_1050k],
        [/^gpt-5\.6/, max_1050k],
        [/^gpt-5\.[45]/, max_1mil],
        [/^gpt-5/, max_400k],
        [/gpt-4\.1/, max_1mil],
        [/gpt-audio/, max_128k],
        [/^o1/, max_128k],
        [/^o[34]/, max_200k],
        [/chatgpt-4o-latest|gpt-4-turbo|gpt-4o|gpt-4-1106|gpt-4-0125|gpt-4-vision/, max_128k],
        [/gpt-3\.5-turbo-1106/, max_16k],
        [/^(gpt-4|gpt-4-0314|gpt-4-0613)$/, max_8k],
        [/^(gpt-4-32k|gpt-4-32k-0314|gpt-4-32k-0613)$/, max_32k],
        [/gpt-realtime/, max_32k],
        [/^(gpt-3\.5-turbo-16k|gpt-3\.5-turbo-16k-0613)$/, max_16k],
        [/^code-davinci-002$/, max_8k],
        [/^(text-curie-001|text-babbage-001|text-ada-001)$/, max_2k],
        [/gpt-3/, max_4k],
    ];

    for (const [regex, max] of contextMap) {
        if (regex.test(value)) {
            return max;
        }
    }

    return null;
}

/**
 * Get the maximum context size for Gemini models based on model identifier and optional model list.
 * @param {string} model Model identifier
 * @param {ProviderModel[]} model_list
 * @returns {number|null} Maximum context size in tokens
 */
function getGeminiMaxContext(model, model_list) {
    if (Array.isArray(model_list) && model_list.length > 0) {
        const contextLength = /** @type {number} */ (model_list.find((record) => record.id === model)?.inputTokenLimit);
        if (Number.isFinite(contextLength) && contextLength > 0) {
            return contextLength;
        }
    }

    /** @type {[RegExp, number][]} */
    const contextMap = [
        [/^gemini-(?:4|helium)(?:-|$)/, max_1mil],
        [/gemini-2\.5-flash-image/, max_32k],
        [/gemini-3\.1-flash-image/, max_128k],
        [/gemini-3-pro-image/, max_64k],
        [/gemini-(?:3[.\d]*|2\.(?:5|0))-(pro|flash)/, max_1mil],
        [/(gemini-exp|learnlm-2\.0-flash|gemini-robotics)/, max_1mil],
        [/gemma-3-27b-it/, max_128k],
        [/gemma-3n-e4b-it/, max_8k],
        [/gemma-3/, max_32k],
        [/gemma-4/, max_256k],
    ];

    for (const [regex, max] of contextMap) {
        if (regex.test(model)) {
            return max;
        }
    }

    return null;
}

/**
 * Get the maximum temperature for Gemini models based on model identifier and optional model list.
 * @param {string} model Model identifier
 * @param {ProviderModel[]} model_list
 * @returns {number} Maximum temperature for Gemini models
 */
function getGeminiMaxTemp(model, model_list) {
    if (Array.isArray(model_list) && model_list.length > 0) {
        const temp = /** @type {number} */ (model_list.find((record) => record.id === model)?.maxTemperature);
        if (Number.isFinite(temp) && temp > 0) {
            return temp;
        }
    }

    if (/(vision|ultra)/.test(model)) {
        return 1.0;
    }

    return 2.0;
}

/**
 * Get the maximum context size for the Groq model
 * @param {string} model Model identifier
 * @returns {number} Maximum context size in tokens
 */
function getGroqMaxContext(model) {
    const contextMap = {
        'gemma2-9b-it': max_8k,
        'llama-3.3-70b-versatile': max_128k,
        'llama-3.1-8b-instant': max_128k,
        'llama3-70b-8192': max_8k,
        'llama3-8b-8192': max_8k,
        'llama-guard-3-8b': max_8k,
        'mixtral-8x7b-32768': max_32k,
        'deepseek-r1-distill-llama-70b': max_128k,
        'llama-3.3-70b-specdec': max_8k,
        'llama-3.2-1b-preview': max_128k,
        'llama-3.2-3b-preview': max_128k,
        'llama-3.2-11b-vision-preview': max_128k,
        'llama-3.2-90b-vision-preview': max_128k,
        'qwen-2.5-32b': max_128k,
        'deepseek-r1-distill-qwen-32b': max_128k,
        'deepseek-r1-distill-llama-70b-specdec': max_128k,
        'mistral-saba-24b': max_32k,
        'meta-llama/llama-4-scout-17b-16e-instruct': max_128k,
        'meta-llama/llama-4-maverick-17b-128e-instruct': max_128k,
        'compound-beta': max_128k,
        'compound-beta-mini': max_128k,
        'qwen/qwen3-32b': max_128k,
    };

    // Return context size if model found, otherwise default to 128k
    return Object.entries(contextMap).find(([key]) => model.includes(key))?.[1] || max_128k;
}

/**
 * Get the maximum context size for the Z.AI model
 * @param {string} model Model identifier
 * @returns {number} Maximum context size in tokens
 */
function getZaiMaxContext(model) {
    const contextMap = {
        'glm-5.4': max_1mil,
        'glm-5.3': max_1mil,
        'glm-5.2': max_1mil,
        'glm-5.1': max_200k,
        'glm-5-turbo': max_200k,
        'glm-5v-turbo': max_200k,
        'glm-5': max_200k,
        'glm-4.7': max_200k,
        'glm-4.7-flash': max_200k,
        'glm-4.7-flashx': max_200k,
        'glm-4.6v': max_128k,
        'glm-4.6v-flash': max_128k,
        'glm-4.6v-flashx': max_128k,
        'glm-4.6': max_200k,
        'glm-4.5': max_128k,
        'glm-4-32b-0414-128k': max_128k,
        'glm-4.5-air': max_128k,
        'glm-4.5v': max_64k,
        'autoglm-phone-multilingual': max_64k,
    };

    // Return context size if model found, otherwise default to 128k
    return Object.entries(contextMap).find(([key]) => model.includes(key))?.[1] || max_128k;
}

/**
 * Get the maximum context size for the SiliconFlow model
 * @param {string} model Model identifier
 * @returns {number} Maximum context size in tokens
 */
function getSiliconflowMaxContext(model) {
    const contextMap = {
        'baidu/ERNIE-4.5-300B-A47B': max_128k,
        'ByteDance-Seed/Seed-OSS-36B-Instruct': max_256k,
        'deepseek-ai/DeepSeek-R1': max_128k,
        'deepseek-ai/DeepSeek-V3': max_128k,
        'deepseek-ai/DeepSeek-V3.1': max_128k,
        'deepseek-ai/DeepSeek-V3.1-Terminus': max_128k,
        'deepseek-ai/DeepSeek-V3.2-Exp': max_128k,
        'deepseek-ai/deepseek-vl2': max_4k,
        'inclusionAI/Ling-1T': max_128k,
        'inclusionAI/Ling-flash-2.0': max_128k,
        'inclusionAI/Ling-mini-2.0': max_128k,
        'inclusionAI/Ring-1T': max_128k,
        'inclusionAI/Ring-flash-2.0': max_128k,
        'meta-llama/Llama-3.3-70B-Instruct': max_32k,
        'meta-llama/Meta-Llama-3.1-8B-Instruct': max_32k,
        'MiniMaxAI/MiniMax-M1-80k': max_128k,
        'MiniMaxAI/MiniMax-M2': max_128k,
        'moonshotai/Kimi-K2-Instruct': max_128k,
        'moonshotai/Kimi-K2-Instruct-0905': max_256k,
        'moonshotai/Kimi-K2-Thinking': max_256k,
        'openai/gpt-oss-120b': max_128k,
        'openai/gpt-oss-20b': max_128k,
        'Qwen/Qwen3-235B-A22B-Instruct-2507': max_256k,
        'Qwen/Qwen3-235B-A22B-Thinking-2507': max_256k,
        'Qwen/Qwen3-30B-A3B-Instruct-2507': max_256k,
        'Qwen/Qwen3-30B-A3B-Thinking-2507': max_256k,
        'Qwen/Qwen3-VL-235B-A22B-Instruct': max_256k,
        'Qwen/Qwen3-VL-235B-A22B-Thinking': max_256k,
        'Qwen/Qwen3-VL-30B-A3B-Instruct': max_256k,
        'Qwen/Qwen3-VL-30B-A3B-Thinking': max_256k,
        'Qwen/Qwen3-VL-32B-Instruct': max_256k,
        'Qwen/Qwen3-VL-32B-Thinking': max_256k,
        'Qwen/Qwen3-VL-8B-Instruct': max_256k,
        'Qwen/Qwen3-VL-8B-Thinking': max_256k,
        'stepfun-ai/step3': max_64k,
        'tencent/Hunyuan-A13B-Instruct': max_128k,
        'zai-org/GLM-4.5': max_128k,
        'zai-org/GLM-4.5-Air': max_128k,
        'zai-org/GLM-4.5V': max_64k,
        'zai-org/GLM-4.6': max_200k,
    };

    // Return context size if model found, otherwise default to 32k
    return Object.entries(contextMap).find(([key]) => model.includes(key))?.[1] || max_32k;
}

/**
 * Get the maximum context size for the Moonshot model
 * @param {string} model Model identifier
 * @returns {number} Maximum context size in tokens
 */
function getMoonshotMaxContext(model) {
    const contextMap = {
        'moonshot-v1-8k': max_8k,
        'moonshot-v1-32k': max_32k,
        'moonshot-v1-128k': max_128k,
        'moonshot-v1-auto': max_128k,
        'moonshot-v1-8k-vision-preview': max_8k,
        'moonshot-v1-32k-vision-preview': max_32k,
        'moonshot-v1-128k-vision-preview': max_128k,
        'kimi-k2-0711-preview': max_32k,
        'kimi-latest': max_256k,
        'kimi-thinking-preview': max_32k,
        'kimi-k2.5': max_256k,
        'kimi-k2-0905-preview': max_256k,
        'kimi-k2-turbo-preview': max_256k,
        'kimi-k2-thinking': max_256k,
        'kimi-k2-thinking-turbo': max_256k,
    };

    // Return context size if model found, otherwise default to 32k
    return Object.entries(contextMap).find(([key]) => model.includes(key))?.[1] || max_32k;
}

/**
 * The slider may be unlocked independently of the real model limit used by getInputBudget.
 * @param {string} source
 * @param {string} id
 * @param {ProviderModel|undefined} model
 * @param {{max_context_unlocked: boolean}} oai_settings
 * @param {ProviderModel[]} model_list
 */
export function contextSliderMaximum(source, id, model, oai_settings, model_list) {
    if (source === chat_completion_sources.MINIMAX) {
        if (id === 'MiniMax-M4') return max_1mil;
        return id === 'M2-her' ? 65536 : 204800;
    }
    if (oai_settings.max_context_unlocked) return unlocked_max;
    switch (source) {
        case chat_completion_sources.OPENAI:
        case chat_completion_sources.AZURE_OPENAI:
            return getMaxContextOpenAI(id) ?? max_128k;
        case chat_completion_sources.CLAUDE:
            return getClaudeMaximum(id) ?? max_200k;
        case chat_completion_sources.MAKERSUITE:
        case chat_completion_sources.VERTEXAI:
            return getGeminiMaxContext(id, model_list) ?? max_128k;
        case chat_completion_sources.OPENROUTER:
        case chat_completion_sources.NANOGPT:
            return model?.context_length || max_128k;
        case chat_completion_sources.MISTRALAI:
            return model?.max_context_length || max_32k;
        case chat_completion_sources.COHERE:
            if (
                id.includes('command-r') ||
                ['c4ai-aya-23', 'c4ai-aya-expanse-32b', 'command-nightly', 'command-a-vision-07-2025'].includes(id)
            )
                return max_128k;
            if (id === 'command-a-03-2025') return max_256k;
            if (['c4ai-aya-23-8b', 'c4ai-aya-expanse-8b'].includes(id)) return max_8k;
            if (['c4ai-aya-vision-8b', 'c4ai-aya-vision-32b'].includes(id)) return max_16k;
            return max_4k;
        case chat_completion_sources.PERPLEXITY:
            if (['sonar', 'sonar-reasoning', 'sonar-reasoning-pro', 'r1-1776'].includes(id)) return 127000;
            if (id === 'sonar-pro') return 200000;
            if (id.includes('llama-3.1')) return 128 * 1024 - (id.includes('online') ? 4000 : 0);
            return max_128k;
        case chat_completion_sources.GROQ:
            return model?.context_window || getGroqMaxContext(id);
        case chat_completion_sources.AI21:
            return max_256k;
        case chat_completion_sources.CUSTOM:
            return unlocked_max;
        case chat_completion_sources.CHUTES:
            return model?.context_length || max_8k;
        case chat_completion_sources.ELECTRONHUB:
            return model?.tokens || max_128k;
        case chat_completion_sources.DEEPSEEK:
            return max_1mil;
        case chat_completion_sources.WORKERS_AI: {
            const property =
                Array.isArray(model?.properties) && model.properties.find((p) => p.property_id === 'context_window');
            return Number(/** @type {{value: string}|undefined} */ (property)?.value) || max_8k;
        }
        case chat_completion_sources.XAI:
            if (id.includes('grok-2-vision')) return max_32k;
            if (id.includes('grok-4-fast')) return max_2mil;
            if (id.includes('grok-4') || id.includes('grok-code')) return max_256k;
            return max_128k;
        case chat_completion_sources.AIMLAPI:
            return (model?.info?.contextLength ?? model?.context_length) || max_32k;
        case chat_completion_sources.MOONSHOT:
            return model?.context_length || getMoonshotMaxContext(id);
        case chat_completion_sources.FIREWORKS:
            return model?.context_length || model?.context_window || max_32k;
        case chat_completion_sources.SILICONFLOW:
            return getSiliconflowMaxContext(id);
        case chat_completion_sources.ZAI:
            return getZaiMaxContext(id);
        default:
            return max_128k;
    }
}

/**
 * @param {string} source
 * @param {string} id
 * @param {ProviderModel[]} model_list
 */
export function temperatureMaximum(source, id, model_list) {
    switch (source) {
        case chat_completion_sources.MAKERSUITE:
        case chat_completion_sources.VERTEXAI:
            return getGeminiMaxTemp(id, model_list);
        case chat_completion_sources.OPENROUTER:
            return id.includes('claude') || id.includes('palm-2') ? claude_max_temp : oai_max_temp;
        case chat_completion_sources.CLAUDE:
        case chat_completion_sources.COHERE:
        case chat_completion_sources.MOONSHOT:
        case chat_completion_sources.MINIMAX:
        case chat_completion_sources.ZAI:
            return claude_max_temp;
        case chat_completion_sources.MISTRALAI:
            return mistral_max_temp;
        case chat_completion_sources.WORKERS_AI:
            return 5;
        default:
            return oai_max_temp;
    }
}

/**
 * Check if the model supports image inlining
 * @param {ChatCompletionSettings} oai_settings
 * @param {ProviderModel[]} model_list
 * @returns {boolean|undefined} True if the model supports image inlining
 */
export function isImageInliningSupported(oai_settings, model_list) {
    if (!oai_settings.media_inlining) {
        return false;
    }

    // gultra just isn't being offered as multimodal, thanks google.
    const visionSupportedModels = [
        // OpenAI
        'chatgpt-4o-latest',
        'gpt-4-turbo',
        'gpt-4-vision',
        'gpt-4.1',
        'gpt-4.5-preview',
        'gpt-4o',
        'gpt-6-astra',
        'gpt-6-sol',
        'gpt-6-luna',
        'gpt-6.1-sol',
        'gpt-6.1-terra',
        'gpt-5',
        'o1',
        'o3',
        'o4-mini',
        // Claude
        'claude-3',
        'claude-fable',
        'claude-opus-4',
        'claude-opus-5',
        'claude-sonnet-4',
        'claude-sonnet-5',
        'claude-haiku-4',
        'claude-haiku-5',
        // Cohere
        'c4ai-aya-vision',
        'command-a-vision',
        // Google AI Studio
        'gemini-2.0',
        'gemini-2.5',
        'gemini-3',
        'gemini-4',
        'gemini-helium',
        'gemini-exp-1206',
        'learnlm',
        'gemini-robotics',
        'gemma-3-27b',
        'gemma-3-12b',
        'gemma-3-4b',
        'gemma-4',
        // MistralAI
        'mistral-small-2503',
        'mistral-small-2506',
        'mistral-small-latest',
        'mistral-medium-latest',
        'mistral-medium-2505',
        'mistral-medium-2508',
        'pixtral',
        // xAI (Grok)
        'grok-4',
        'grok-2-vision',
        // Moonshot
        'moonshot-v1-8k-vision-preview',
        'moonshot-v1-32k-vision-preview',
        'moonshot-v1-128k-vision-preview',
        'kimi-k2.5',
        'kimi-latest',
        // DeepSeek
        'deepseek-flash',
        'deepseek-v4-flash',
        // Z.AI (GLM)
        'glm-5.4',
        'glm-5.3-flash',
        'glm-4.5v',
        'glm-4.6v',
        'glm-5v-turbo',
        'autoglm-phone',
        // SiliconFlow
        'Qwen/Qwen3-VL-32B-Instruct',
        'Qwen/Qwen3-VL-8B-Instruct',
        'Qwen/Qwen3-VL-235B-A22B-Instruct',
        'Qwen/Qwen3-VL-30B-A3B-Instruct',
        'zai-org/GLM-4.5V',
    ];

    switch (oai_settings.chat_completion_source) {
        case chat_completion_sources.OPENAI:
        case chat_completion_sources.AZURE_OPENAI: {
            // Only OpenRouter can use the null website model.
            const model = /** @type {string} */ (getChatCompletionModel(oai_settings));
            const excluded = ['gpt-4-turbo-preview', 'o1-mini', 'o3-mini'];
            if (excluded.some((name) => model.includes(name))) return false;
            return visionSupportedModels.some((name) => model.includes(name));
        }
        case chat_completion_sources.MAKERSUITE:
            return visionSupportedModels.some((model) => oai_settings.google_model.includes(model));
        case chat_completion_sources.VERTEXAI:
            return visionSupportedModels.some((model) => oai_settings.vertexai_model.includes(model));
        case chat_completion_sources.CLAUDE:
            return visionSupportedModels.some((model) => oai_settings.claude_model.includes(model));
        case chat_completion_sources.OPENROUTER:
            return (
                Array.isArray(model_list) &&
                model_list
                    .find((m) => m.id === oai_settings.openrouter_model)
                    ?.architecture?.input_modalities?.includes('image')
            );
        case chat_completion_sources.CUSTOM:
            return true;
        case chat_completion_sources.MISTRALAI:
            return (
                Array.isArray(model_list) &&
                model_list.find((m) => m.id === oai_settings.mistralai_model)?.capabilities?.vision
            );
        case chat_completion_sources.COHERE:
            return visionSupportedModels.some((model) => oai_settings.cohere_model.includes(model));
        case chat_completion_sources.XAI:
            // TODO: xAI's /models endpoint doesn't return modality info
            return visionSupportedModels.some((model) => oai_settings.xai_model.includes(model));
        case chat_completion_sources.AIMLAPI:
            return (
                Array.isArray(model_list) &&
                model_list
                    .find((m) => m.id === oai_settings.aimlapi_model)
                    ?.features?.includes('openai/chat-completion.vision')
            );
        case chat_completion_sources.CHUTES:
            return (
                Array.isArray(model_list) &&
                model_list.find((m) => m.id === oai_settings.chutes_model)?.input_modalities?.includes('image')
            );
        case chat_completion_sources.ELECTRONHUB:
            return (
                Array.isArray(model_list) &&
                model_list.find((m) => m.id === oai_settings.electronhub_model)?.metadata?.vision
            );
        case chat_completion_sources.POLLINATIONS:
            return (
                Array.isArray(model_list) &&
                model_list.find((m) => m.id === oai_settings.pollinations_model)?.input_modalities?.includes('image')
            );
        case chat_completion_sources.MOONSHOT:
            return (
                Array.isArray(model_list) &&
                model_list.find((m) => m.id === oai_settings.moonshot_model)?.supports_image_in
            );
        case chat_completion_sources.NANOGPT:
            return (
                Array.isArray(model_list) &&
                model_list.find((m) => m.id === oai_settings.nanogpt_model)?.capabilities?.vision
            );
        case chat_completion_sources.ZAI:
            return visionSupportedModels.some((model) => oai_settings.zai_model.includes(model));
        case chat_completion_sources.SILICONFLOW:
            return visionSupportedModels.some((model) => oai_settings.siliconflow_model.includes(model));
        case chat_completion_sources.DEEPSEEK:
            return visionSupportedModels.some((model) => oai_settings.deepseek_model.includes(model));
        case chat_completion_sources.WORKERS_AI: {
            const waiModel =
                Array.isArray(model_list) && model_list.find((m) => m.id === oai_settings.workers_ai_model);
            return Boolean(
                waiModel &&
                Array.isArray(waiModel.properties) &&
                waiModel.properties.some((p) => p.property_id === 'vision' && p.value === 'true'),
            );
        }
        case chat_completion_sources.FIREWORKS:
            return (
                Array.isArray(model_list) &&
                model_list.find((m) => m.id === oai_settings.fireworks_model)?.supports_image_input
            );
        default:
            return false;
    }
}

/**
 * Check if the model supports video inlining
 * @param {ChatCompletionSettings} oai_settings
 * @param {ProviderModel[]} model_list
 * @returns {boolean|undefined} True if the model supports video inlining
 */
export function isVideoInliningSupported(oai_settings, model_list) {
    if (!oai_settings.media_inlining) {
        return false;
    }

    const videoSupportedModels = [
        // Gemini
        'gemini-2.0',
        'gemini-2.5',
        'gemini-exp-1206',
        'gemini-3',
        'gemini-4',
        'gemini-helium',
        'gemma-4',
        // Z.AI (GLM)
        'glm-5.4',
        'glm-5.3-flash',
        'glm-4.5v',
        'glm-4.6v',
        'glm-5v-turbo',
    ];

    switch (oai_settings.chat_completion_source) {
        case chat_completion_sources.MAKERSUITE:
            return videoSupportedModels.some((model) => oai_settings.google_model.includes(model));
        case chat_completion_sources.VERTEXAI:
            return videoSupportedModels.some((model) => oai_settings.vertexai_model.includes(model));
        case chat_completion_sources.OPENROUTER:
            return (
                Array.isArray(model_list) &&
                model_list
                    .find((m) => m.id === oai_settings.openrouter_model)
                    ?.architecture?.input_modalities?.includes('video')
            );
        case chat_completion_sources.ZAI:
            return videoSupportedModels.some((model) => oai_settings.zai_model.includes(model));
        default:
            return false;
    }
}

/**
 * Check if the model supports audio inlining
 * @param {ChatCompletionSettings} oai_settings
 * @param {ProviderModel[]} model_list
 * @returns {boolean|undefined} True if the model supports audio inlining
 */
export function isAudioInliningSupported(oai_settings, model_list) {
    if (!oai_settings.media_inlining) {
        return false;
    }

    const audioSupportedModels = [
        'gemini-2.0',
        'gemini-2.5',
        'gemini-3',
        'gemini-4',
        'gemini-helium',
        'gemini-exp-1206',
        'gpt-4o-audio',
        'gpt-4o-realtime',
        'gpt-4o-mini-audio',
        'gpt-4o-mini-realtime',
        'gpt-audio',
        'gpt-realtime',
    ];

    switch (oai_settings.chat_completion_source) {
        case chat_completion_sources.OPENAI:
            return audioSupportedModels.some((model) => oai_settings.openai_model.includes(model));
        case chat_completion_sources.MAKERSUITE:
            return audioSupportedModels.some((model) => oai_settings.google_model.includes(model));
        case chat_completion_sources.VERTEXAI:
            return audioSupportedModels.some((model) => oai_settings.vertexai_model.includes(model));
        case chat_completion_sources.OPENROUTER:
            return (
                Array.isArray(model_list) &&
                model_list
                    .find((m) => m.id === oai_settings.openrouter_model)
                    ?.architecture?.input_modalities?.includes('audio')
            );
        case chat_completion_sources.CUSTOM:
            return true;
        default:
            return false;
    }
}
