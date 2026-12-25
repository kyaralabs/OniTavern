import { chat_completion_sources as sources } from './prompt-constants.js';

/**
 * @typedef {Partial<Record<`${string}_model`, string>>} ModelIds
 * @typedef {ModelIds & {chat_completion_source: string, vertexai_auth_mode?: string, show_external_models?: boolean, sort_models?: string, group_models?: boolean}} ModelSettings
 * @typedef {{id: string, text: string, group: string}} ModelChoice
 */

/**
 * Fields used from provider status responses. Each source supplies different metadata.
 * @typedef {object} ProviderModel
 * @property {string} id
 * @property {string} [name]
 * @property {string} [type]
 * @property {string[]} [endpoints]
 * @property {string[]} [features]
 * @property {string[]} [supported_parameters]
 * @property {string[]} [supported_features]
 * @property {boolean} [tools]
 * @property {boolean} [supports_tools]
 * @property {string[]} [input_modalities]
 * @property {{input_modalities?: string[]}} [architecture]
 * @property {{completion_chat?: boolean, function_calling?: boolean, vision?: boolean}} [capabilities]
 * @property {{supported_reasoning_efforts?: string[], function_call?: boolean, vision?: boolean}} [metadata]
 * @property {boolean} [supports_image_in]
 * @property {boolean} [supports_image_input]
 * @property {number} [inputTokenLimit]
 * @property {number} [maxTemperature]
 * @property {number} [tokens]
 * @property {number} [context_length]
 * @property {number} [context_window]
 * @property {number} [max_context_length]
 * @property {{name?: string, developer?: string, contextLength?: number}} [info]
 * @property {{property_id: string, value: string}[]} [properties]
 * @property {Record<string, number|string>} [pricing]
 */

export const OPENROUTER_WEBSITE = 'OR_Website';

/**
 * The settings file uses the original Google name for AI Studio.
 * @param {string} source
 * @returns {`${string}_model`}
 */
export function modelSetting(source) {
    return source === sources.MAKERSUITE ? 'google_model' : `${source}_model`;
}

/**
 * The ID saved by the picker, /model and Connection Profiles.
 * @param {ModelSettings} settings
 */
export function selectedModel(settings) {
    const id = settings[modelSetting(settings.chat_completion_source)];
    return typeof id === 'string' ? id : '';
}

/**
 * Only at the request boundary does the OpenRouter website choice mean no explicit model.
 * @param {string} source
 * @param {string} id
 */
export function requestModel(source, id) {
    return source === sources.OPENROUTER && id === OPENROUTER_WEBSITE ? null : id;
}

/**
 * @param {ModelSettings} settings
 * @returns {string|null} Model sent to the provider, or null for the OpenRouter website choice.
 */
export function getChatCompletionModel(settings) {
    return requestModel(settings.chat_completion_source, selectedModel(settings));
}

/**
 * @param {string} source
 * @param {ModelChoice[]} choices
 * @param {string} query
 * @param {(choices: ModelChoice[], query: string) => ModelChoice | undefined} fuzzy
 * @returns {ModelChoice | undefined}
 */
export function matchModel(source, choices, query, fuzzy) {
    const id = query.trim();
    if (!id) return;
    if (source === sources.CUSTOM) return { id, text: id, group: '' };
    const exact = (/** @type {string} */ value) => value.trim().toLowerCase() === id.toLowerCase();
    const match = choices.find((choice) => exact(choice.id)) ?? choices.find((choice) => exact(choice.text));
    // Azure reports the model behind the deployment. A near match cannot change that deployment.
    if (match || source === sources.AZURE_OPENAI) return match;
    return fuzzy(choices, id);
}

// Each entry is an ID, or [ID, label] where the label differs. Empty group names mean ungrouped.
const GEMINI_4 = ['gemini-4-carbon', 'gemini-4-neon', 'gemini-4-hydrogen'];
const GEMINI_MODELS = {
    'Gemini 3.8': ['gemini-3.8-flash'],
    'Gemini 3.7': ['gemini-3.7-flash'],
    'Gemini 3.6': ['gemini-3.6-flash'],
    'Gemini 3.5': ['gemini-3.5-flash', 'gemini-3.5-flash-lite'],
    'Gemini 3.1': ['gemini-3.1-pro-preview', 'gemini-3.1-flash-lite', 'gemini-3.1-flash-image'],
    'Gemini 3.0': ['gemini-3-pro-image', 'gemini-3-flash-preview'],
    'Gemini 2.5': ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.5-flash-image'],
};

/** @type {Record<string, Record<string, (string | [string, string])[]>>} */
const OFFLINE_MODELS = {
    openai: {
        'GPT-6': ['gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna'],
        'GPT-5.6': ['gpt-5.6', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna'],
        'GPT-5.5': ['gpt-5.5', 'gpt-5.5-2026-04-23'],
        'GPT-5.4': [
            'gpt-5.4',
            'gpt-5.4-2026-03-05',
            'gpt-5.4-mini',
            'gpt-5.4-mini-2026-03-17',
            'gpt-5.4-nano',
            'gpt-5.4-nano-2026-03-17',
        ],
        'GPT-5.3': [['gpt-5.3-chat-latest', 'gpt-5.3-chat-latest (deprecated)']],
        'GPT-5.2': ['gpt-5.2', 'gpt-5.2-2025-12-11', ['gpt-5.2-chat-latest', 'gpt-5.2-chat-latest (deprecated)']],
        'GPT-5.1': ['gpt-5.1', 'gpt-5.1-2025-11-13', ['gpt-5.1-chat-latest', 'gpt-5.1-chat-latest (deprecated)']],
        'GPT-5': [
            'gpt-5',
            ['gpt-5-2025-08-07', 'gpt-5-2025-08-07 (deprecated)'],
            ['gpt-5-chat-latest', 'gpt-5-chat-latest (deprecated)'],
            'gpt-5-mini',
            ['gpt-5-mini-2025-08-07', 'gpt-5-mini-2025-08-07 (deprecated)'],
            'gpt-5-nano',
            ['gpt-5-nano-2025-08-07', 'gpt-5-nano-2025-08-07 (deprecated)'],
        ],
        'GPT-4.1': [
            'gpt-4.1',
            'gpt-4.1-2025-04-14',
            'gpt-4.1-mini',
            'gpt-4.1-mini-2025-04-14',
            ['gpt-4.1-nano', 'gpt-4.1-nano (deprecated)'],
            ['gpt-4.1-nano-2025-04-14', 'gpt-4.1-nano-2025-04-14 (deprecated)'],
        ],
        o4: [
            ['o4-mini', 'o4-mini (deprecated)'],
            ['o4-mini-2025-04-16', 'o4-mini-2025-04-16 (deprecated)'],
        ],
        o3: [
            'o3',
            ['o3-2025-04-16', 'o3-2025-04-16 (deprecated)'],
            ['o3-mini', 'o3-mini (deprecated)'],
            ['o3-mini-2025-01-31', 'o3-mini-2025-01-31 (deprecated)'],
        ],
        o1: [
            ['o1', 'o1 (deprecated)'],
            ['o1-2024-12-17', 'o1-2024-12-17 (deprecated)'],
        ],
        'GPT-4o': ['gpt-4o', 'gpt-4o-2024-11-20', 'gpt-4o-2024-08-06', 'gpt-4o-2024-05-13'],
        'GPT-4o mini': ['gpt-4o-mini', 'gpt-4o-mini-2024-07-18'],
        'GPT-4 Turbo and GPT-4': [
            ['gpt-4-turbo', 'gpt-4-turbo (deprecated)'],
            ['gpt-4-turbo-2024-04-09', 'gpt-4-turbo-2024-04-09 (deprecated)'],
            ['gpt-4', 'gpt-4 (deprecated)'],
            ['gpt-4-0613', 'gpt-4-0613 (2023, deprecated)'],
        ],
        'GPT-3.5 Turbo': [
            ['gpt-3.5-turbo', 'gpt-3.5-turbo (deprecated)'],
            ['gpt-3.5-turbo-0125', 'gpt-3.5-turbo-0125 (2024, deprecated)'],
            ['gpt-3.5-turbo-1106', 'gpt-3.5-turbo-1106 (2023, deprecated)'],
            ['gpt-3.5-turbo-instruct', 'gpt-3.5-turbo-instruct (deprecated)'],
        ],
        Other: [
            ['babbage-002', 'babbage-002 (deprecated)'],
            ['davinci-002', 'davinci-002 (deprecated)'],
        ],
    },
    claude: {
        Versions: [
            'claude-fable-5-2',
            'claude-fable-5-1',
            'claude-fable-5',
            'claude-opus-5-5',
            'claude-opus-5',
            'claude-sonnet-5-5',
            'claude-sonnet-5',
            'claude-haiku-5-5',
            'claude-opus-4-8',
            'claude-opus-4-7',
            'claude-opus-4-6',
            'claude-opus-4-5',
            'claude-opus-4-5-20251101',
            'claude-sonnet-4-6',
            ['claude-sonnet-4-5', 'claude-sonnet-4-5 (deprecated)'],
            ['claude-sonnet-4-5-20250929', 'claude-sonnet-4-5-20250929 (deprecated)'],
            'claude-haiku-4-5',
            'claude-haiku-4-5-20251001',
        ],
    },
    ai21: {
        'Jamba (Latest)': ['jamba-mini', 'jamba-large'],
        'Jamba 1.7': ['jamba-1.7-mini', 'jamba-1.7-large'],
        'Jamba 1.6 (Deprecated)': ['jamba-1.6-mini', 'jamba-1.6-large'],
        'Jamba 1.5 (Deprecated)': ['jamba-1.5-mini', 'jamba-1.5-large'],
        'Jamba-Instruct (Deprecated)': ['jamba-instruct-preview'],
    },
    makersuite: {
        'Gemini 4': GEMINI_4,
        ...GEMINI_MODELS,
        'Gemini 2.0': [
            ['gemini-2.0-flash-001', 'gemini-2.0-flash-001 (deprecated)'],
            ['gemini-2.0-flash', 'gemini-2.0-flash (deprecated)'],
            ['gemini-2.0-flash-lite-001', 'gemini-2.0-flash-lite-001 (deprecated)'],
            ['gemini-2.0-flash-lite', 'gemini-2.0-flash-lite (deprecated)'],
        ],
        Gemma: [
            'gemma-4-31b-it',
            'gemma-4-26b-a4b-it',
            'gemma-3n-e4b-it',
            'gemma-3n-e2b-it',
            'gemma-3-27b-it',
            'gemma-3-12b-it',
            'gemma-3-4b-it',
            'gemma-3-1b-it',
        ],
        LearnLM: ['learnlm-2.0-flash-experimental'],
        'Robotics-ER': ['gemini-robotics-er-1.5-preview'],
    },
    vertexai: {
        'Gemini 4': [...GEMINI_4, 'gemini-helium'],
        ...GEMINI_MODELS,
        'Gemini 2.0': [
            ['gemini-2.0-flash', 'gemini-2.0-flash (deprecated)'],
            ['gemini-2.0-flash-001', 'gemini-2.0-flash-001 (deprecated)'],
            ['gemini-2.0-flash-lite-001', 'gemini-2.0-flash-lite-001 (deprecated)'],
        ],
    },
    groq: {
        '': [
            'qwen/qwen3-32b',
            'deepseek-r1-distill-llama-70b',
            'gemma2-9b-it',
            'meta-llama/llama-4-scout-17b-16e-instruct',
            'meta-llama/llama-4-maverick-17b-128e-instruct',
            'llama-3.1-8b-instant',
            'llama-3.3-70b-versatile',
            'llama-guard-3-8b',
            'llama3-70b-8192',
            'llama3-8b-8192',
            'mistral-saba-24b',
        ],
    },
    deepseek: { '': ['deepseek-flash', 'deepseek-v4-pro'] },
    minimax: {
        '': [
            'MiniMax-M4',
            'MiniMax-M2.7',
            'MiniMax-M2.7-highspeed',
            'MiniMax-M2.5',
            'MiniMax-M2.5-highspeed',
            'MiniMax-M2.1',
            'MiniMax-M2.1-highspeed',
            'MiniMax-M2',
            'M2-her',
        ],
    },
    perplexity: {
        'Perplexity Sonar Models': [
            'sonar',
            'sonar-pro',
            'sonar-reasoning',
            'sonar-reasoning-pro',
            'sonar-deep-research',
        ],
        'Offline Models': ['r1-1776'],
        'Deprecated Models': [
            'llama-3.1-sonar-small-128k-online',
            'llama-3.1-sonar-large-128k-online',
            'llama-3.1-sonar-huge-128k-online',
            'llama-3.1-sonar-small-128k-chat',
            'llama-3.1-sonar-large-128k-chat',
        ],
    },
    cohere: {
        Stable: [
            'c4ai-aya-23-8b',
            'c4ai-aya-23',
            'c4ai-aya-expanse-8b',
            'c4ai-aya-expanse-32b',
            'c4ai-aya-vision-8b',
            'c4ai-aya-vision-32b',
            'command-light',
            'command',
            'command-r',
            'command-r-plus',
            'command-r-08-2024',
            'command-r-plus-08-2024',
            'command-r7b-12-2024',
            'command-a-03-2025',
            'command-a-vision-07-2025',
        ],
        Nightly: ['command-light-nightly', 'command-nightly'],
    },
    moonshot: {
        '': [
            'kimi-k2-0711-preview',
            'moonshot-v1-8k',
            'moonshot-v1-32k',
            'moonshot-v1-128k',
            'moonshot-v1-auto',
            'kimi-latest',
            'moonshot-v1-8k-vision-preview',
            'moonshot-v1-32k-vision-preview',
            'moonshot-v1-128k-vision-preview',
            'kimi-thinking-preview',
        ],
    },
    zai: {
        '': [
            'glm-5.4',
            'glm-5.3',
            'glm-5.3-flash',
            'glm-5.2',
            'glm-5-turbo',
            'glm-5v-turbo',
            'glm-5.1',
            'glm-5',
            'glm-4.7',
            'glm-4.7-flash',
            'glm-4.7-flashx',
            'glm-4.6',
            'glm-4.6v',
            'glm-4.6v-flash',
            'glm-4.6v-flashx',
            'glm-4.5v',
            'glm-4.5',
            'glm-4.5-air',
            'glm-4.5-x',
            'glm-4.5-airx',
            'glm-4.5-flash',
            'glm-4-32b-0414-128k',
            'autoglm-phone-multilingual',
        ],
    },
};

/**
 * @param {string} source
 * @returns {ModelChoice[]}
 */
export function offlineModels(source) {
    return Object.entries(OFFLINE_MODELS[source] ?? {}).flatMap(([group, entries]) =>
        entries.map((entry) => {
            const [id, text = id] = Array.isArray(entry) ? entry : [entry];
            return { id, text, group };
        }),
    );
}

/**
 * @param {string} source
 * @param {ProviderModel} model
 */
function isChatModel(source, model) {
    if (typeof model?.id !== 'string' || !model.id) return false;
    switch (source) {
        case sources.AIMLAPI:
            return model.type === 'chat-completion';
        case sources.MISTRALAI:
            return model.capabilities?.completion_chat;
        case sources.ELECTRONHUB:
            return model.endpoints?.includes('/v1/chat/completions');
        case sources.CHUTES:
            return !model.id.toLowerCase().includes('affine');
        default:
            return true;
    }
}

/**
 * @param {string} source
 * @param {ProviderModel} model
 */
function label(source, model) {
    switch (source) {
        case sources.AIMLAPI:
            return model.info?.name || model.id;
        case sources.OPENROUTER:
        case sources.ELECTRONHUB:
        case sources.NANOGPT:
        case sources.FIREWORKS:
            return model.name || model.id;
        default:
            return model.id;
    }
}

/**
 * @param {string} source
 * @param {ProviderModel} model
 */
function vendor(source, model) {
    switch (source) {
        case sources.OPENROUTER:
        case sources.CHUTES:
            return model.id.split('/')[0];
        case sources.ELECTRONHUB:
            return label(source, model).split(':')[0].trim() || 'Other';
        case sources.NANOGPT:
            return (
                model.id
                    .split(model.id.includes('/') ? '/' : '-')[0]
                    .trim()
                    .toLowerCase() || 'Other'
            );
        case sources.AIMLAPI:
            return model.info?.developer || 'Other';
        default:
            return '';
    }
}

/**
 * @param {string} source
 * @param {ProviderModel} model
 * @param {string|undefined} sort
 */
function sortValue(source, model, sort) {
    if (sort === 'context_length') {
        if (source === sources.ELECTRONHUB) return -Number(model.tokens || 0);
        if (source === sources.AIMLAPI) return -Number(model.info?.contextLength || 0);
        return -Number(model.context_length || 0);
    }
    const input = sort === 'pricing.input' || sort === 'pricing.prompt';
    const output = sort === 'pricing.output' || sort === 'pricing.completion';
    if (source !== sources.AIMLAPI && (input || output)) {
        const { pricing } = model;
        if (source === sources.CHUTES || source === sources.ELECTRONHUB) {
            return parseFloat(/** @type {string} */ ((input ? pricing?.input : pricing?.output) || 0));
        }
        return parseFloat(/** @type {string} */ ((input ? pricing?.prompt : pricing?.completion) || 0));
    }
    return label(source, model);
}

/**
 * Keep metadata for context limits, capabilities and pricing in the same order as the picker.
 * @param {ModelSettings} settings
 * @param {ProviderModel[]} data
 */
function liveModels(settings, data) {
    const source = settings.chat_completion_source;
    const models = data.filter((model) => isChatModel(source, model));
    if (source === sources.AZURE_OPENAI) return models.slice(0, 1);
    const sortable = [sources.OPENROUTER, sources.ELECTRONHUB, sources.CHUTES, sources.NANOGPT, sources.AIMLAPI];
    /** @type {(a: ProviderModel, b: ProviderModel) => number} */
    const byId = (a, b) => a.id.localeCompare(b.id);
    if (!sortable.includes(source) && source !== sources.FIREWORKS) return models.sort(byId);
    const sort = source === sources.FIREWORKS ? 'alphabetically' : settings.sort_models;
    models.sort((a, b) => {
        const x = sortValue(source, a, sort);
        const y = sortValue(source, b, sort);
        // The source and sort mode determine the type of both keys.
        return (
            (typeof x === 'string' ? x.localeCompare(/** @type {string} */ (y)) : x - /** @type {number} */ (y)) ||
            byId(a, b)
        );
    });
    if (!settings.group_models || source === sources.FIREWORKS) return models;
    return Array.from(Map.groupBy(models, (model) => vendor(source, model)).values()).flat();
}

/** @param {string} source */
function replacesOfflineModels(source) {
    return [sources.GROQ, sources.MOONSHOT, sources.DEEPSEEK].includes(source);
}

/**
 * Some providers report different limits even for a listed offline model.
 * @param {string} source
 * @param {string} id
 */
export function needsModelStatus(source, id) {
    if (source === sources.CUSTOM || (source === sources.OPENROUTER && id === OPENROUTER_WEBSITE)) return false;
    if (replacesOfflineModels(source) || source === sources.MAKERSUITE) return true;
    return !offlineModels(source).some((choice) => choice.id === id);
}

/**
 * A null response means the provider hasn't answered yet. Keep a saved live ID while connecting.
 * Once the list arrives, resolve stale IDs against the same filtered choices the user sees.
 * @param {ModelSettings} settings Chat Completion settings
 * @param {ProviderModel[] | null} data Provider status records, before filtering
 * @param {ModelIds} defaults Default Chat Completion settings
 * @param {string} websiteLabel Localized label for OpenRouter's website choice
 */
export function modelSelection(settings, data, defaults, websiteLabel) {
    const source = settings.chat_completion_source;
    let id = selectedModel(settings);
    const fallback = defaults[modelSetting(source)] ?? '';
    if (source === sources.CLAUDE) id = id.replace('claude-v', 'claude-');
    if (source === sources.AI21 && id.startsWith('j2-')) id = fallback;

    const models = liveModels(settings, data ?? []);
    // Express mode cannot use the service-account-only group. /model and profiles use this same list.
    const offline = offlineModels(source).filter(
        (choice) =>
            source !== sources.VERTEXAI || settings.vertexai_auth_mode === 'full' || choice.group !== 'Gemini 4',
    );
    const external = source === sources.OPENAI && settings.show_external_models;
    const google = source === sources.MAKERSUITE;
    const replace = replacesOfflineModels(source);
    const dynamic = !offline.length || replace || external || google;
    const choices = replace && models.length ? [] : offline;
    if (source === sources.OPENROUTER) {
        choices.push({ id: OPENROUTER_WEBSITE, text: websiteLabel, group: '' });
    }
    const ids = new Set(choices.map((choice) => choice.id));
    if (dynamic) {
        for (const model of models) {
            if (ids.has(model.id)) continue;
            ids.add(model.id);
            const group = external ? 'External' : google ? 'Other' : settings.group_models ? vendor(source, model) : '';
            choices.push({ id: model.id, text: label(source, model), group });
        }
    }

    if (source === sources.CUSTOM) {
        id ||= models[0]?.id ?? '';
    } else if (source === sources.AZURE_OPENAI && data !== null) {
        id = models[0]?.id ?? '';
    } else if (id && dynamic && data === null && !ids.has(id)) {
        choices.push({ id, text: id, group: '' });
    } else if (!ids.has(id)) {
        if (source === sources.OPENROUTER) id = OPENROUTER_WEBSITE;
        else if (google && models.length) id = models[0].id;
        else id = (!dynamic || external) && ids.has(fallback) ? fallback : (choices[0]?.id ?? '');
    }
    return { id, choices, models };
}
