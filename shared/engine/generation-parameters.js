import { chat_completion_sources } from './prompt-constants.js';
import { getChatCompletionModel, OPENROUTER_WEBSITE } from './chat-completion-models.js';
import { max_4k } from './model-limits.js';
import { character_names_behavior } from './chat-completion-history.js';
import { tool_reasoning_modes } from './chat-completion.js';
import {
    chatCompletionDefaultPrompts,
    promptManagerDefaultPromptOrders,
    default_impersonation_prompt,
    default_wi_format,
    default_new_chat_prompt,
    default_new_group_chat_prompt,
    default_new_example_chat_prompt,
    default_continue_nudge_prompt,
    default_personality_format,
    default_scenario_format,
    default_group_nudge_prompt,
} from './prompt-defaults.js';

const openai_max_stop_strings = 4;

export const textCompletionModels = [
    'gpt-3.5-turbo-instruct',
    'gpt-3.5-turbo-instruct-0914',
    'text-davinci-003',
    'text-davinci-002',
    'text-davinci-001',
    'text-curie-001',
    'text-babbage-001',
    'text-ada-001',
    'code-davinci-002',
    'code-davinci-001',
    'code-cushman-002',
    'code-cushman-001',
    'text-davinci-edit-001',
    'code-davinci-edit-001',
    'text-embedding-ada-002',
    'text-similarity-davinci-001',
    'text-similarity-curie-001',
    'text-similarity-babbage-001',
    'text-similarity-ada-001',
    'text-search-davinci-doc-001',
    'text-search-curie-doc-001',
    'text-search-babbage-doc-001',
    'text-search-ada-doc-001',
    'code-search-babbage-code-001',
    'code-search-ada-code-001',
];

export const continue_postfix_types = {
    NONE: '',
    SPACE: ' ',
    NEWLINE: '\n',
    DOUBLE_NEWLINE: '\n\n',
};

export const custom_prompt_post_processing_types = {
    NONE: '',
    /** @deprecated Use MERGE instead. */
    CLAUDE: 'claude',
    MERGE: 'merge',
    MERGE_TOOLS: 'merge_tools',
    SEMI: 'semi',
    SEMI_TOOLS: 'semi_tools',
    STRICT: 'strict',
    STRICT_TOOLS: 'strict_tools',
    SINGLE: 'single',
};

const openrouter_middleout_types = {
    AUTO: 'auto',
    ON: 'on',
    OFF: 'off',
};

const reasoning_effort_types = {
    auto: 'auto',
    low: 'low',
    medium: 'medium',
    high: 'high',
    min: 'min',
    max: 'max',
};

const verbosity_levels = {
    auto: 'auto',
    low: 'low',
    medium: 'medium',
    high: 'high',
};

export const ZAI_ENDPOINT = {
    COMMON: 'common',
    CODING: 'coding',
};

export const POLLINATIONS_ENDPOINT = {
    AUTHENTICATED: 'authenticated',
    ANONYMOUS: 'anonymous',
};

export const SILICONFLOW_ENDPOINT = {
    GLOBAL: 'global',
    CN: 'cn',
};

export const MINIMAX_ENDPOINT = {
    GLOBAL: 'global',
    CN: 'cn',
};

/**
 * @typedef {typeof default_settings} ChatCompletionSettings
 * @typedef {import('./chat-completion-models.js').ProviderModel} ProviderModel
 * @typedef {{role: string, name?: string, content: string | {type: string, [key: string]: unknown}[]}} ChatCompletionMessage
 * @typedef {typeof import('../../src/schemas/chat-completions.ts').chatCompletions['POST /api/backends/chat-completions/generate']['body']} RequestSchema
 * @typedef {{messages: ChatCompletionMessage[], temperature?: number, top_p?: number, max_tokens?: number, max_completion_tokens?: number} & import('zod').input<RequestSchema>} GenerationRequest
 * @typedef {Partial<Record<typeof ADDITIONAL_PARAMETER_FIELDS[number], string>>} AdditionalParameters
 */

/**
 * @typedef {object} GenerationInputs
 * @property {string} name1
 * @property {string} name2
 * @property {ProviderModel[]} modelList
 * @property {boolean} requestTokenProbabilities
 * @property {() => string[]} getGroupNames
 * @property {() => string | undefined} getCurrentChatId
 * @property {(limit?: number) => string[]} getCustomStoppingStrings
 * @property {(value: string) => string} substituteParams
 * @property {() => Promise<void>} validateReverseProxy
 * @property {(value: number, min: number, max: number) => number} clamp
 * @property {{canPerformToolCalls: (type: string, settings: ChatCompletionSettings, model: string|null) => boolean, registerFunctionToolsOpenAI: (data: GenerationRequest) => Promise<unknown>}} toolManager
 */

export const default_settings = {
    token_estimates: undefined,
    preset_settings_openai: 'Default',
    temp_openai: 1.0,
    freq_pen_openai: 0,
    pres_pen_openai: 0,
    top_p_openai: 1.0,
    top_k_openai: 0,
    min_p_openai: 0,
    top_a_openai: 0,
    repetition_penalty_openai: 1,
    stream_openai: false,
    openai_max_context: max_4k,
    openai_max_tokens: 300,
    ...chatCompletionDefaultPrompts,
    ...promptManagerDefaultPromptOrders,
    send_if_empty: '',
    impersonation_prompt: default_impersonation_prompt,
    new_chat_prompt: default_new_chat_prompt,
    new_group_chat_prompt: default_new_group_chat_prompt,
    new_example_chat_prompt: default_new_example_chat_prompt,
    continue_nudge_prompt: default_continue_nudge_prompt,
    wi_format: default_wi_format,
    group_nudge_prompt: default_group_nudge_prompt,
    scenario_format: default_scenario_format,
    personality_format: default_personality_format,
    sort_models: 'alphabetically',
    group_models: false,
    openai_model: 'gpt-6-sol',
    openai_token_limit_parameter: 'auto',
    claude_model: 'claude-sonnet-5-5',
    google_model: 'gemini-3.8-flash',
    vertexai_model: 'gemini-3.8-flash',
    ai21_model: 'jamba-large',
    mistralai_model: 'mistral-large-latest',
    cohere_model: 'command-r-plus',
    perplexity_model: 'sonar-pro',
    groq_model: 'llama-3.3-70b-versatile',
    chutes_model: 'deepseek-ai/DeepSeek-V3-0324',
    siliconflow_model: 'deepseek-ai/DeepSeek-V3',
    siliconflow_endpoint: SILICONFLOW_ENDPOINT.GLOBAL,
    minimax_model: 'MiniMax-M2.7',
    minimax_endpoint: MINIMAX_ENDPOINT.GLOBAL,
    electronhub_model: 'gpt-4o-mini',
    nanogpt_model: 'gpt-4o-mini',
    nanogpt_provider: '',
    nanogpt_payg_override: false,
    deepseek_model: 'deepseek-flash',
    aimlapi_model: 'chatgpt-4o-latest',
    xai_model: 'grok-3-beta',
    pollinations_model: 'openai',
    pollinations_endpoint: POLLINATIONS_ENDPOINT.AUTHENTICATED,
    moonshot_model: 'kimi-latest',
    fireworks_model: 'accounts/fireworks/models/kimi-k2-instruct',
    zai_model: 'glm-4.6',
    zai_endpoint: ZAI_ENDPOINT.COMMON,
    workers_ai_model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    workers_ai_account_id: '',
    azure_base_url: '',
    azure_deployment_name: '',
    azure_api_version: '2024-02-15-preview',
    azure_openai_model: '',
    custom_model: '',
    custom_url: '',
    additional_parameters: /** @type {Record<string, AdditionalParameters>} */ ({}),
    custom_include_body: '',
    custom_exclude_body: '',
    custom_include_headers: '',
    openrouter_model: OPENROUTER_WEBSITE,
    openrouter_use_fallback: false,
    openrouter_providers: /** @type {string[]} */ ([]),
    openrouter_quantizations: /** @type {string[]} */ ([]),
    openrouter_allow_fallbacks: true,
    openrouter_middleout: openrouter_middleout_types.ON,
    tool_reasoning_mode: tool_reasoning_modes.DISABLED,
    reverse_proxy: '',
    chat_completion_source: chat_completion_sources.OPENAI,
    max_context_unlocked: false,
    show_external_models: false,
    proxy_password: '',
    assistant_prefill: '',
    assistant_impersonation: '',
    use_sysprompt: false,
    vertexai_auth_mode: 'express',
    vertexai_region: 'us-central1',
    vertexai_express_project_id: '',
    squash_system_messages: false,
    media_inlining: true,
    inline_image_quality: 'auto',
    bypass_status_check: false,
    continue_prefill: false,
    function_calling: false,
    tool_call_recurse_limit: 5,
    names_behavior: character_names_behavior.DEFAULT,
    continue_postfix: continue_postfix_types.SPACE,
    custom_prompt_post_processing: custom_prompt_post_processing_types.NONE,
    show_thoughts: true,
    reasoning_effort: reasoning_effort_types.auto,
    verbosity: verbosity_levels.auto,
    enable_web_search: false,
    request_images: false,
    request_image_aspect_ratio: '',
    request_image_resolution: '',
    seed: -1,
    n: 1,
    bind_preset_to_connection: true,
    extensions: {},
};

export const ADDITIONAL_PARAMETER_FIELDS = Object.freeze(
    /** @type {const} */ (['include_body', 'exclude_body', 'include_headers']),
);

/**
 * Gets the additional parameters of a Chat Completion source.
 * Custom keeps them in its own three settings; every other source has an entry in `additional_parameters`.
 * @param {ChatCompletionSettings} settings Chat Completion settings
 * @param {string} [source] Chat Completion source, defaults to the selected one
 * @returns {{include_body: string, exclude_body: string, include_headers: string}} YAML text per field, empty if unset
 */
export function getAdditionalParameters(settings, source = settings.chat_completion_source) {
    const stored =
        source === chat_completion_sources.CUSTOM
            ? {
                  include_body: settings.custom_include_body,
                  exclude_body: settings.custom_exclude_body,
                  include_headers: settings.custom_include_headers,
              }
            : settings.additional_parameters?.[source];
    return {
        include_body: String(stored?.include_body ?? ''),
        exclude_body: String(stored?.exclude_body ?? ''),
        include_headers: String(stored?.include_headers ?? ''),
    };
}

/**
 * Expand macros only in the parameters chosen for this request.
 * @param {Record<string, unknown>} payload
 * @param {string} source
 * @param {AdditionalParameters} parameters
 * @param {GenerationInputs['substituteParams']} substituteParams
 */
export function applyAdditionalParameters(payload, source, parameters, substituteParams) {
    const custom = source === chat_completion_sources.CUSTOM;
    if (!custom && !Object.values(parameters).some(Boolean)) return;

    /** @type {Record<string, unknown>} */
    const fields = custom ? payload : (payload.additional_parameters = {});
    for (const field of ADDITIONAL_PARAMETER_FIELDS) {
        fields[custom ? `custom_${field}` : field] = substituteParams(String(parameters[field] ?? ''));
    }
}

/**
 * Get the reasoning effort from chat completion settings
 * @param {ChatCompletionSettings} settings Chat completion settings
 * @param {string|null} model Model name
 * @param {ProviderModel[]} model_list Provider status for ElectronHub
 * @returns {string|undefined} Reasoning effort, if present
 */
function getReasoningEffort(settings, model, model_list) {
    model ??= getChatCompletionModel(settings);
    const modelName = String(model);

    // These sources expect the effort as string.
    const reasoningEffortSources = [
        chat_completion_sources.OPENAI,
        chat_completion_sources.AZURE_OPENAI,
        chat_completion_sources.CUSTOM,
        chat_completion_sources.XAI,
        chat_completion_sources.AIMLAPI,
        chat_completion_sources.OPENROUTER,
        chat_completion_sources.POLLINATIONS,
        chat_completion_sources.PERPLEXITY,
        chat_completion_sources.ELECTRONHUB,
        chat_completion_sources.CHUTES,
        chat_completion_sources.DEEPSEEK,
        chat_completion_sources.FIREWORKS,
    ];

    if (!reasoningEffortSources.includes(settings.chat_completion_source)) {
        return settings.reasoning_effort;
    }

    function resolveReasoningEffort() {
        if (settings.chat_completion_source === chat_completion_sources.DEEPSEEK) {
            switch (settings.reasoning_effort) {
                case reasoning_effort_types.auto:
                    return undefined;
                case reasoning_effort_types.min:
                case reasoning_effort_types.low:
                    return reasoning_effort_types.low;
                case reasoning_effort_types.max:
                    return reasoning_effort_types.max;
                default:
                    return reasoning_effort_types.high;
            }
        }

        if (settings.chat_completion_source === chat_completion_sources.FIREWORKS) {
            switch (settings.reasoning_effort) {
                case reasoning_effort_types.auto:
                    return undefined;
                case reasoning_effort_types.min:
                    return settings.show_thoughts ? reasoning_effort_types.low : 'none';
                default:
                    return settings.reasoning_effort;
            }
        }

        if (settings.chat_completion_source === chat_completion_sources.CUSTOM && /^koboldcpp\/(.+)$/.test(modelName)) {
            switch (settings.reasoning_effort) {
                case reasoning_effort_types.auto:
                    return undefined;
                case reasoning_effort_types.min:
                    return 'minimal';
                case reasoning_effort_types.low:
                    return 'low';
                case reasoning_effort_types.medium:
                    return 'medium';
                case reasoning_effort_types.high:
                    return 'high';
                case reasoning_effort_types.max:
                    return 'xhigh';
                default:
                    return settings.reasoning_effort;
            }
        }

        switch (settings.reasoning_effort) {
            case reasoning_effort_types.auto:
                return undefined;
            case reasoning_effort_types.min:
                if (chat_completion_sources.OPENROUTER === settings.chat_completion_source && !settings.show_thoughts) {
                    return 'none';
                }

                if (
                    [chat_completion_sources.OPENAI, chat_completion_sources.AZURE_OPENAI].includes(
                        settings.chat_completion_source,
                    )
                ) {
                    if (/^gpt-(?:5\.[456]|6-(?:sol|luna)|6\.1-terra)/.test(modelName)) {
                        return 'none';
                    }
                    if (/^gpt-5/.test(modelName)) {
                        return reasoning_effort_types.min;
                    }
                }

                return reasoning_effort_types.low;
            case reasoning_effort_types.max:
                if (
                    [chat_completion_sources.OPENAI, chat_completion_sources.AZURE_OPENAI].includes(
                        settings.chat_completion_source,
                    ) &&
                    /^gpt-6(?:\.\d+)?-/.test(modelName)
                ) {
                    return reasoning_effort_types.max;
                }
                if (
                    [chat_completion_sources.OPENAI, chat_completion_sources.AZURE_OPENAI].includes(
                        settings.chat_completion_source,
                    ) &&
                    /^gpt-5\.6/.test(modelName)
                ) {
                    // GPT-5.6 reserves "max" effort for the Responses API.
                    return 'xhigh';
                }
                return reasoning_effort_types.high;
            default:
                return settings.reasoning_effort;
        }
    }

    const reasoningEffort = resolveReasoningEffort();

    // Check if the resolved effort supported by the model
    if (settings.chat_completion_source === chat_completion_sources.ELECTRONHUB) {
        if (Array.isArray(model_list) && reasoningEffort) {
            const currentModel = model_list.find((m) => m.id === model);
            const supportedEfforts = currentModel?.metadata?.supported_reasoning_efforts;
            if (Array.isArray(supportedEfforts) && supportedEfforts.includes(reasoningEffort)) {
                return reasoningEffort;
            }
            return undefined;
        }
    }

    return reasoningEffort;
}

/**
 * Get the verbosity from chat completion settings
 * @param {ChatCompletionSettings} settings Chat completion settings
 * @returns {string|undefined} Verbosity level, if present
 */
function getVerbosity(settings) {
    if (settings.verbosity === verbosity_levels.auto) {
        return undefined;
    }

    // TODO: Adjust verbosity based on model capabilities
    return settings.verbosity;
}

/**
 * Apply the token limit after any per-request overrides. A preset can choose the key independently of sampling.
 * @param {Pick<GenerationRequest, 'chat_completion_source' | 'model' | 'max_tokens' | 'max_completion_tokens'>} payload
 * @param {ChatCompletionSettings} settings
 * @param {number} [limit]
 */
export function applyOpenAITokenLimit(payload, settings, limit = payload.max_completion_tokens ?? payload.max_tokens) {
    if (
        payload.chat_completion_source !== chat_completion_sources.OPENAI ||
        (payload.model !== null && textCompletionModels.includes(payload.model)) ||
        limit == null
    )
        return;

    const mode = settings.openai_token_limit_parameter;
    const modelName = String(payload.model);
    const major = /^(?:openai\/)?gpt-(\d+)(?:\.\d+)?(?:-|$)/i.exec(modelName)?.[1];
    const modern = Number(major) >= 5 || payload.max_completion_tokens != null || /^o[134]/.test(modelName);
    if (mode === 'max_completion_tokens' || (mode !== 'max_tokens' && modern)) {
        payload.max_completion_tokens = limit;
        delete payload.max_tokens;
    } else {
        payload.max_tokens = limit;
        delete payload.max_completion_tokens;
    }
}

/**
 * Build the generation parameter object for an OAI request.
 * @param {GenerationInputs} inputs
 * @param {ChatCompletionSettings} settings Initial chat completion settings
 * @param {string|null} model Model name or the OpenRouter website choice
 * @param {string} type Request type (impersonate, quiet, continue, etc)
 * @param {ChatCompletionMessage[]} messages Array of chat completion messages
 * @param {{jsonSchema?: Record<string, unknown>|null, additionalParameters?: AdditionalParameters}} [options] Additional request options
 */
export async function createGenerationParameters(
    inputs,
    settings,
    model,
    type,
    messages,
    { jsonSchema = null, additionalParameters = getAdditionalParameters(settings) } = {},
) {
    const {
        getCustomStoppingStrings,
        getGroupNames,
        getCurrentChatId,
        substituteParams,
        validateReverseProxy,
        clamp,
        toolManager: ToolManager,
    } = inputs;
    // RegExp coerces the OpenRouter website choice to "null". Keep the actual request value intact.
    const modelName = String(model);
    // HACK: Filter out null and non-object messages
    if (!Array.isArray(messages)) {
        throw new Error('messages must be an array');
    }
    messages = messages.filter((msg) => msg && typeof msg === 'object');

    // DeepSeek only accepts image blocks in user messages. Media can also be
    // attached to system and assistant messages by the shared inlining path.
    const isDeepSeekVisionModel = typeof model === 'string' && /deepseek-(?:v4-)?flash/i.test(modelName);
    if (isDeepSeekVisionModel) {
        messages = messages.flatMap((message) => {
            if (!['system', 'assistant'].includes(message.role) || !Array.isArray(message.content)) {
                return [message];
            }

            const content = message.content.filter((block) => block?.type !== 'image_url');
            return content.length > 0 ? [{ ...message, content }] : [];
        });
    }

    // "OpenAI-like" sources
    const gptSources = [
        chat_completion_sources.OPENAI,
        chat_completion_sources.AZURE_OPENAI,
        chat_completion_sources.OPENROUTER,
    ];

    // Sources that support the "seed" parameter
    const seedSupportedSources = [
        chat_completion_sources.OPENAI,
        chat_completion_sources.AZURE_OPENAI,
        chat_completion_sources.OPENROUTER,
        chat_completion_sources.MISTRALAI,
        chat_completion_sources.CUSTOM,
        chat_completion_sources.COHERE,
        chat_completion_sources.GROQ,
        chat_completion_sources.ELECTRONHUB,
        chat_completion_sources.NANOGPT,
        chat_completion_sources.XAI,
        chat_completion_sources.POLLINATIONS,
        chat_completion_sources.AIMLAPI,
        chat_completion_sources.VERTEXAI,
        chat_completion_sources.MAKERSUITE,
        chat_completion_sources.CHUTES,
    ];

    // Sources that support proxying
    const proxySupportedSources = [
        chat_completion_sources.CLAUDE,
        chat_completion_sources.OPENAI,
        chat_completion_sources.MISTRALAI,
        chat_completion_sources.MAKERSUITE,
        chat_completion_sources.VERTEXAI,
        chat_completion_sources.DEEPSEEK,
        chat_completion_sources.XAI,
        chat_completion_sources.ZAI,
        chat_completion_sources.MOONSHOT,
    ];

    // Sources that support logprobs
    const logprobsSupportedSources = [
        chat_completion_sources.OPENAI,
        chat_completion_sources.AZURE_OPENAI,
        chat_completion_sources.OPENROUTER,
        chat_completion_sources.CUSTOM,
        chat_completion_sources.DEEPSEEK,
        chat_completion_sources.XAI,
        chat_completion_sources.AIMLAPI,
        chat_completion_sources.CHUTES,
    ];

    // Sources that support "n" parameter for multi-swipe
    const multiswipeSources = [
        chat_completion_sources.OPENAI,
        chat_completion_sources.AZURE_OPENAI,
        chat_completion_sources.CUSTOM,
        chat_completion_sources.XAI,
        chat_completion_sources.AIMLAPI,
        chat_completion_sources.MOONSHOT,
    ];

    const isO1 = gptSources.includes(settings.chat_completion_source) && ['o1-2024-12-17', 'o1'].includes(modelName);
    const isWorkersAIJsonMode = settings.chat_completion_source === chat_completion_sources.WORKERS_AI && jsonSchema;
    const stream = settings.stream_openai && type !== 'quiet' && !isO1 && !isWorkersAIJsonMode;

    const noMultiSwipeTypes = ['quiet', 'impersonate', 'continue'];
    const canMultiSwipe =
        settings.n > 1 &&
        !noMultiSwipeTypes.includes(type) &&
        multiswipeSources.includes(settings.chat_completion_source);

    /** @type {GenerationRequest} */
    const generate_data = {
        type: type,
        messages: messages,
        model: model,
        temperature: Number(settings.temp_openai),
        frequency_penalty: Number(settings.freq_pen_openai),
        presence_penalty: Number(settings.pres_pen_openai),
        top_p: Number(settings.top_p_openai),
        max_tokens: settings.openai_max_tokens,
        stream: stream,
        stop: getCustomStoppingStrings(openai_max_stop_strings),
        chat_completion_source: settings.chat_completion_source,
        n: canMultiSwipe ? settings.n : undefined,
        user_name: inputs.name1,
        char_name: inputs.name2,
        group_names: getGroupNames(),
        include_reasoning: Boolean(settings.show_thoughts),
        reasoning_effort: getReasoningEffort(settings, model, inputs.modelList),
        enable_web_search: Boolean(settings.enable_web_search),
        request_images: Boolean(settings.request_images),
        request_image_resolution: String(settings.request_image_resolution),
        request_image_aspect_ratio: String(settings.request_image_aspect_ratio),
        custom_prompt_post_processing: settings.custom_prompt_post_processing,
        verbosity: getVerbosity(settings),
    };

    if (settings.chat_completion_source === chat_completion_sources.AZURE_OPENAI) {
        generate_data.azure_base_url = settings.azure_base_url;
        generate_data.azure_deployment_name = settings.azure_deployment_name;
        generate_data.azure_api_version = settings.azure_api_version;
        // Reasoning effort is not supported on some Azure models (e.g. GPT-3.x, GPT-4.x)
        if (/^gpt-[34]/.test(modelName)) {
            delete generate_data.reasoning_effort;
        }
    }

    if (!canMultiSwipe && ToolManager.canPerformToolCalls(type, settings, model)) {
        await ToolManager.registerFunctionToolsOpenAI(generate_data);
    }

    // Empty array will produce a validation error
    if (!Array.isArray(generate_data.stop) || !generate_data.stop.length) {
        delete generate_data.stop;
    }

    if (settings.reverse_proxy && proxySupportedSources.includes(settings.chat_completion_source)) {
        await validateReverseProxy();
        generate_data.reverse_proxy = settings.reverse_proxy;
        generate_data.proxy_password = settings.proxy_password;
    }

    // Add logprobs request (max 5 per OpenAI docs)
    const useLogprobs = !!inputs.requestTokenProbabilities;
    if (useLogprobs && logprobsSupportedSources.includes(settings.chat_completion_source)) {
        generate_data.logprobs = 5;
    }

    // Remove logprobs/stop-strings if not supported by the model
    const isVision = (/** @type {string|null} */ m) =>
        ['gpt', 'vision'].every((x) => typeof m === 'string' && m.includes(x));
    if (gptSources.includes(settings.chat_completion_source) && isVision(model)) {
        delete generate_data.stop;
        delete generate_data.logprobs;
    }
    if (gptSources.includes(settings.chat_completion_source) && /gpt-4.5/.test(modelName)) {
        delete generate_data.logprobs;
    }

    if (settings.chat_completion_source === chat_completion_sources.CLAUDE) {
        generate_data.top_k = Number(settings.top_k_openai);
        generate_data.use_sysprompt = settings.use_sysprompt;
        generate_data.stop = getCustomStoppingStrings(); // Claude shouldn't have limits on stop strings.
        // Don't add a prefill on quiet gens (summarization) and when using continue prefill.
        if (type !== 'quiet' && !(type === 'continue' && settings.continue_prefill)) {
            generate_data.assistant_prefill =
                type === 'impersonate'
                    ? substituteParams(settings.assistant_impersonation)
                    : substituteParams(settings.assistant_prefill);
        }
    }

    if (settings.chat_completion_source === chat_completion_sources.OPENROUTER) {
        generate_data.top_k = Number(settings.top_k_openai);
        generate_data.min_p = Number(settings.min_p_openai);
        generate_data.repetition_penalty = Number(settings.repetition_penalty_openai);
        generate_data.top_a = Number(settings.top_a_openai);
        generate_data.use_fallback = settings.openrouter_use_fallback;
        generate_data.provider = settings.openrouter_providers;
        generate_data.quantizations = settings.openrouter_quantizations;
        generate_data.allow_fallbacks = settings.openrouter_allow_fallbacks;
        generate_data.middleout = settings.openrouter_middleout;
    }

    if (settings.chat_completion_source === chat_completion_sources.NANOGPT) {
        generate_data.nanogpt_provider = settings.nanogpt_provider;
        generate_data.nanogpt_payg_override = settings.nanogpt_payg_override;
    }

    if (settings.chat_completion_source === chat_completion_sources.FIREWORKS && type !== 'quiet') {
        generate_data.chat_id = getCurrentChatId();
    }

    if (
        [chat_completion_sources.MAKERSUITE, chat_completion_sources.VERTEXAI].includes(settings.chat_completion_source)
    ) {
        const stopStringsLimit = 5;
        generate_data.top_k = Number(settings.top_k_openai);
        generate_data.stop = getCustomStoppingStrings(stopStringsLimit)
            .slice(0, stopStringsLimit)
            .filter((x) => x.length >= 1 && x.length <= 16);
        generate_data.use_sysprompt = settings.use_sysprompt;
        if (settings.chat_completion_source === chat_completion_sources.VERTEXAI) {
            generate_data.vertexai_auth_mode = settings.vertexai_auth_mode;
            generate_data.vertexai_region = settings.vertexai_region;
            generate_data.vertexai_express_project_id = settings.vertexai_express_project_id;
        }
    }

    if (settings.chat_completion_source === chat_completion_sources.MISTRALAI) {
        generate_data.safe_prompt = false; // already defaults to false, but just incase they change that in the future.
        generate_data.stop = getCustomStoppingStrings(); // Mistral shouldn't have limits on stop strings.
    }

    if (settings.chat_completion_source === chat_completion_sources.CUSTOM) {
        generate_data.custom_url = settings.custom_url;
    }
    applyAdditionalParameters(generate_data, settings.chat_completion_source, additionalParameters, substituteParams);

    if (settings.chat_completion_source === chat_completion_sources.COHERE) {
        // Clamp to 0.01 -> 0.99
        generate_data.top_p = Math.min(Math.max(Number(settings.top_p_openai), 0.01), 0.99);
        generate_data.top_k = Number(settings.top_k_openai);
        // Clamp to 0 -> 1
        generate_data.frequency_penalty = Math.min(Math.max(Number(settings.freq_pen_openai), 0), 1);
        generate_data.presence_penalty = Math.min(Math.max(Number(settings.pres_pen_openai), 0), 1);
        generate_data.stop = getCustomStoppingStrings(5);
    }

    if (settings.chat_completion_source === chat_completion_sources.PERPLEXITY) {
        generate_data.top_k = Number(settings.top_k_openai);
        generate_data.frequency_penalty = Number(settings.freq_pen_openai);
        generate_data.presence_penalty = Number(settings.pres_pen_openai);
        delete generate_data.stop;
    }

    // https://console.groq.com/docs/openai
    if (settings.chat_completion_source === chat_completion_sources.GROQ) {
        delete generate_data.logprobs;
        delete generate_data.top_logprobs;
        delete generate_data.n;
    }

    // https://api-docs.deepseek.com/api/create-chat-completion
    if (settings.chat_completion_source === chat_completion_sources.DEEPSEEK) {
        generate_data.top_p = generate_data.top_p || Number.EPSILON;
    }

    if (settings.chat_completion_source === chat_completion_sources.XAI) {
        const xaiModel = /** @type {string} */ (model);
        if (xaiModel.includes('grok-3-mini')) {
            delete generate_data.presence_penalty;
            delete generate_data.frequency_penalty;
            delete generate_data.stop;
        } else {
            // As of 2025/09/21, only grok-3-mini accepts reasoning_effort
            delete generate_data.reasoning_effort;
        }

        if (xaiModel.includes('grok-4') || xaiModel.includes('grok-code')) {
            delete generate_data.presence_penalty;
            delete generate_data.frequency_penalty;

            // grok-4-fast-non-reasoning accepts stop
            if (!xaiModel.includes('grok-4-fast-non-reasoning')) {
                delete generate_data.stop;
            }
        }
    }

    // https://docs.electronhub.ai/api-reference/chat/completions
    if (settings.chat_completion_source === chat_completion_sources.ELECTRONHUB) {
        generate_data.top_k = Number(settings.top_k_openai);
    }

    if (settings.chat_completion_source === chat_completion_sources.CHUTES) {
        generate_data.min_p = Number(settings.min_p_openai);
        generate_data.top_k = settings.top_k_openai > 0 ? Number(settings.top_k_openai) : undefined;
        generate_data.repetition_penalty = Number(settings.repetition_penalty_openai);
        generate_data.stop = getCustomStoppingStrings();
    }

    // https://docs.z.ai/api-reference/llm/chat-completion
    if (settings.chat_completion_source === chat_completion_sources.ZAI) {
        generate_data.top_p = generate_data.top_p || 0.01;
        generate_data.stop = getCustomStoppingStrings(1);
        generate_data.zai_endpoint = settings.zai_endpoint || ZAI_ENDPOINT.COMMON;
        delete generate_data.presence_penalty;
        delete generate_data.frequency_penalty;
    }

    if (settings.chat_completion_source === chat_completion_sources.POLLINATIONS) {
        generate_data.pollinations_endpoint = settings.pollinations_endpoint || POLLINATIONS_ENDPOINT.AUTHENTICATED;
    }

    if (settings.chat_completion_source === chat_completion_sources.SILICONFLOW) {
        generate_data.siliconflow_endpoint = settings.siliconflow_endpoint || SILICONFLOW_ENDPOINT.GLOBAL;
    }

    if (settings.chat_completion_source === chat_completion_sources.MINIMAX) {
        generate_data.minimax_endpoint = settings.minimax_endpoint || MINIMAX_ENDPOINT.GLOBAL;
        // MiniMax requires temperature in (0.0, 1.0]; zero is rejected.
        if (typeof generate_data.temperature === 'number' && Number.isFinite(generate_data.temperature)) {
            generate_data.temperature = clamp(generate_data.temperature, Number.EPSILON, 1.0);
        }
    }

    if (settings.chat_completion_source === chat_completion_sources.WORKERS_AI) {
        generate_data.workers_ai_account_id = settings.workers_ai_account_id;
        generate_data.top_k = settings.top_k_openai > 0 ? Math.min(Number(settings.top_k_openai), 50) : undefined;
        generate_data.repetition_penalty = Number(settings.repetition_penalty_openai);
        generate_data.seed = settings.seed >= 1 ? Number(settings.seed) : undefined;
        generate_data.top_p = Math.max(Number(settings.top_p_openai), 0.001);
        delete generate_data.n;
    }

    // https://docs.nano-gpt.com/api-reference/endpoint/chat-completion#temperature-&-nucleus
    if (settings.chat_completion_source === chat_completion_sources.NANOGPT) {
        generate_data.top_k = Number(settings.top_k_openai);
        generate_data.min_p = Number(settings.min_p_openai);
        generate_data.repetition_penalty = Number(settings.repetition_penalty_openai);
        generate_data.top_a = Number(settings.top_a_openai);
    }

    // https://platform.moonshot.ai/docs/api/chat#public-service-address
    if (settings.chat_completion_source === chat_completion_sources.MOONSHOT) {
        // >Kimi API is fully compatible with OpenAI's API format
        if (/kimi-k2.5/.test(modelName)) {
            delete generate_data.temperature;
            delete generate_data.top_p;
            delete generate_data.frequency_penalty;
            delete generate_data.presence_penalty;
        }
    }

    if (seedSupportedSources.includes(settings.chat_completion_source) && settings.seed >= 0) {
        generate_data.seed = settings.seed;
    }

    if (
        ([chat_completion_sources.OPENAI, chat_completion_sources.AZURE_OPENAI].includes(
            settings.chat_completion_source,
        ) &&
            /^(o1|o3|o4)/.test(modelName)) ||
        (chat_completion_sources.OPENROUTER === settings.chat_completion_source &&
            /^openai\/(o1|o3|o4)/.test(modelName))
    ) {
        generate_data.max_completion_tokens = generate_data.max_tokens;
        delete generate_data.max_tokens;
        delete generate_data.logprobs;
        delete generate_data.top_logprobs;
        delete generate_data.stop;
        delete generate_data.temperature;
        delete generate_data.top_p;
        delete generate_data.frequency_penalty;
        delete generate_data.presence_penalty;
        if (/^(openai\/)?(o1)/.test(modelName)) {
            generate_data.messages.forEach((msg) => {
                if (msg.role === 'system') {
                    msg.role = 'user';
                }
            });
            delete generate_data.n;
            delete generate_data.tools;
            delete generate_data.tool_choice;
        }
    }

    if (gptSources.includes(settings.chat_completion_source) && /gpt-5/.test(modelName)) {
        generate_data.max_completion_tokens = generate_data.max_tokens;
        delete generate_data.max_tokens;
        delete generate_data.logprobs;
        delete generate_data.top_logprobs;
        if (/gpt-5-chat-latest/.test(modelName)) {
            delete generate_data.tools;
            delete generate_data.tool_choice;
        } else if (
            /gpt-5\.(1|2|3|4)/.test(modelName) &&
            !/chat-latest/.test(modelName) &&
            !generate_data.reasoning_effort
        ) {
            delete generate_data.frequency_penalty;
            delete generate_data.presence_penalty;
            delete generate_data.stop;
        } else {
            delete generate_data.temperature;
            delete generate_data.top_p;
            delete generate_data.frequency_penalty;
            delete generate_data.presence_penalty;
            delete generate_data.stop;
        }
    }

    if (gptSources.includes(settings.chat_completion_source) && /gpt-6(?:\.\d+)?-/.test(modelName)) {
        generate_data.max_completion_tokens = generate_data.max_tokens;
        delete generate_data.max_tokens;
        if (/gpt-(?:6-astra|6\.1-sol)/.test(modelName) || generate_data.reasoning_effort !== 'none') {
            delete generate_data.temperature;
            delete generate_data.top_p;
            delete generate_data.logprobs;
            delete generate_data.top_logprobs;
        }
    }

    // Claude Fable / Claude 5 models removed sampling parameters and reject them with HTTP 400,
    // including via OpenAI-compatible proxies. Unanchored to also match prefixed ids
    // like 'anthropic/claude-fable-5' or 'anthropic/claude-opus-5'.
    if (/claude-(fable|opus-5|sonnet-5|haiku-5)/.test(modelName)) {
        delete generate_data.temperature;
        delete generate_data.top_p;
        delete generate_data.top_k;
        delete generate_data.frequency_penalty;
        delete generate_data.presence_penalty;
        // Keep reasoning_effort for the native Claude source, where the backend maps it to
        // adaptive thinking; proxies may translate it into a thinking budget that these models reject.
        if (settings.chat_completion_source !== chat_completion_sources.CLAUDE) {
            delete generate_data.reasoning_effort;
        }
    }

    if (jsonSchema) {
        generate_data.json_schema = jsonSchema;
    }

    applyOpenAITokenLimit(generate_data, settings);
    return { generate_data, stream, canMultiSwipe };
}
