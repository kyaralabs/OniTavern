/*
 * CODE FOR OPENAI SUPPORT
 * By CncAnon (@CncAnon1)
 * https://github.com/CncAnon1/TavernAITurbo
 */
import { Fuse, DOMPurify, yaml } from '../lib.js';

import {
    abortStatusCheck,
    cancelStatusCheck,
    characters,
    event_types,
    eventSource,
    Generate,
    getCurrentChatId,
    getExtensionPrompt,
    getExtensionPromptMaxDepth,
    getMediaDisplay,
    getMediaIndex,
    getRequestHeaders,
    is_send_press,
    name1,
    name2,
    resultCheckStatus,
    saveSettingsDebounced,
    setOnlineStatus,
    settingsReady,
    startStatusLoading,
    substituteParams,
    substituteParamsExtended,
    system_message_types,
    this_chid,
} from '../script.js';
import { getGroupNames, selected_group } from './group-chats.js';

import { PromptManager } from './PromptManager.js';
import {
    chatCompletionDefaultPrompts,
    default_main_prompt,
    default_nsfw_prompt,
    default_jailbreak_prompt,
    default_impersonation_prompt,
    default_enhance_definitions_prompt,
    default_wi_format,
    default_new_chat_prompt,
    default_new_group_chat_prompt,
    default_new_example_chat_prompt,
    default_continue_nudge_prompt,
    default_personality_format,
    default_scenario_format,
    default_group_nudge_prompt,
} from '#shared/prompt-defaults.js';

import {
    forceCharacterEditorTokenize,
    getCustomStoppingStrings,
    persona_description_positions,
    power_user,
} from './power-user.js';
import { SECRET_KEYS, secret_state, writeSecret } from './secrets.js';

import { getEventSourceStream } from './sse-stream.js';
import {
    clamp,
    createThumbnail,
    delay,
    download,
    getAudioDurationFromDataURL,
    getBase64Async,
    getFileText,
    getImageSizeFromDataURL,
    getSortableDelay,
    getStringHash,
    getVideoDurationFromDataURL,
    isDataURL,
    isUuid,
    isValidUrl,
    resetScrollHeight,
    showRequestError,
    stringFormat,
    textValueMatcher,
} from './utils.js';
import { migratePromptFields } from '#shared/settings.js';
import { isRetiredChatSource } from '#shared/removed-apis.js';
import { removeLogitBias } from '#shared/removed-sources.js';
import { trackPromptUsage } from './token-usage.js';
import { messageTokens, requestTokens, inputBudget, retryBudget } from './tokenizers.js';
import { isMobile } from './RossAscends-mods.js';
import { saveLogprobsForActiveMessage } from './logprobs.js';
import { SlashCommandParser } from './slash-commands/SlashCommandParser.js';
import { SlashCommand } from './slash-commands/SlashCommand.js';
import { ARGUMENT_TYPE, SlashCommandArgument } from './slash-commands/SlashCommandArgument.js';
import { renderTemplateAsync } from './templates.js';
import { SlashCommandEnumValue } from './slash-commands/SlashCommandEnumValue.js';
import { callGenericPopup, Popup, POPUP_RESULT, POPUP_TYPE } from './popup.js';
import { t } from './i18n.js';
import { ToolManager } from './tool-calling.js';
import { accountStorage } from './util/AccountStorage.js';
import { chat_completion_sources } from './constants.js';
import {
    modelSetting,
    needsModelStatus,
    selectedModel,
    getChatCompletionModel as requestModelForSettings,
    offlineModels,
    modelSelection,
} from '#shared/chat-completion-models.js';
import {
    modelMaximum,
    contextSliderMaximum,
    temperatureMaximum,
    isImageInliningSupported as supportsImages,
    isAudioInliningSupported as supportsAudio,
    isVideoInliningSupported as supportsVideo,
} from '#shared/model-limits.js';
import {
    ADDITIONAL_PARAMETER_FIELDS,
    POLLINATIONS_ENDPOINT,
    continue_postfix_types,
    custom_prompt_post_processing_types,
    default_settings,
    textCompletionModels,
    getAdditionalParameters as readAdditionalParameters,
    applyAdditionalParameters as applyParameters,
    createGenerationParameters as buildGenerationParameters,
} from '#shared/generation-parameters.js';
export {
    applyOpenAITokenLimit,
    ZAI_ENDPOINT,
    SILICONFLOW_ENDPOINT,
    MINIMAX_ENDPOINT,
} from '#shared/generation-parameters.js';
import {
    createChatCompletionTypes,
    IdentifierNotFoundError,
    TokenBudgetExceededError,
} from '#shared/chat-completion-messages.js';
import {
    character_names_behavior,
    formatChatHistory,
    formatChatExamples,
    parseChatExample,
} from '#shared/chat-completion-history.js';
import {
    buildChatCompletion,
    formatWorldInfo as formatLore,
    getToolReasoningMode,
    isReasoningSignatureSupported as supportsSignature,
    tool_reasoning_modes,
} from '#shared/chat-completion.js';
import {
    syncNanoGptProvidersForModel,
    syncOpenRouterProvidersForModel,
    updateNanoGptProvidersWarning,
    updateOpenRouterProvidersWarning,
} from './model-providers.js';

export { getPromptPosition, getPromptRole } from '#shared/chat-completion.js';
export {
    POLLINATIONS_ENDPOINT,
    custom_prompt_post_processing_types,
    chat_completion_sources,
    tool_reasoning_modes,
    ChatCompletion,
    openai_messages_count,
    oai_settings,
    loadOpenAISettings,
    setOpenAIMessages,
    setOpenAIMessageExamples,
    setupChatCompletionPromptManager,
    sendOpenAIRequest,
    IdentifierNotFoundError,
    Message,
    MessageCollection,
};

let openai_messages_count = 0;

export let model_list = [];

const sensitiveFields = [
    'reverse_proxy',
    'proxy_password',
    'custom_url',
    'custom_include_body',
    'custom_exclude_body',
    'custom_include_headers',
    'vertexai_region',
    'vertexai_express_project_id',
    'azure_base_url',
    'azure_deployment_name',
    'workers_ai_account_id',
];

/**
 * preset_name -> [selector, setting_name, is_checkbox, is_connection]
 * @type {Record<string, [string, string, boolean, boolean]>}
 */
export const settingsToUpdate = {
    chat_completion_source: ['#chat_completion_source', 'chat_completion_source', false, true],
    temperature: ['#temp_openai', 'temp_openai', false, false],
    frequency_penalty: ['#freq_pen_openai', 'freq_pen_openai', false, false],
    presence_penalty: ['#pres_pen_openai', 'pres_pen_openai', false, false],
    top_p: ['#top_p_openai', 'top_p_openai', false, false],
    top_k: ['#top_k_openai', 'top_k_openai', false, false],
    top_a: ['#top_a_openai', 'top_a_openai', false, false],
    min_p: ['#min_p_openai', 'min_p_openai', false, false],
    repetition_penalty: ['#repetition_penalty_openai', 'repetition_penalty_openai', false, false],
    max_context_unlocked: ['#oai_max_context_unlocked', 'max_context_unlocked', true, false],
    group_models: ['#cc_group_models', 'group_models', true, true],
    sort_models: ['#cc_sort_models', 'sort_models', false, true],
    openrouter_use_fallback: ['#openrouter_use_fallback', 'openrouter_use_fallback', true, true],
    openrouter_providers: ['#openrouter_providers_chat', 'openrouter_providers', false, true],
    openrouter_quantizations: ['#openrouter_quantizations_chat', 'openrouter_quantizations', false, true],
    openrouter_allow_fallbacks: ['#openrouter_allow_fallbacks', 'openrouter_allow_fallbacks', true, true],
    openrouter_middleout: ['#openrouter_middleout', 'openrouter_middleout', false, true],
    tool_reasoning_mode: ['#tool_reasoning_mode', 'tool_reasoning_mode', false, false],
    siliconflow_endpoint: ['#siliconflow_endpoint', 'siliconflow_endpoint', false, true],
    minimax_endpoint: ['#minimax_endpoint', 'minimax_endpoint', false, true],
    nanogpt_provider: ['#nanogpt_provider', 'nanogpt_provider', false, true],
    nanogpt_payg_override: ['#nanogpt_payg_override', 'nanogpt_payg_override', true, true],
    pollinations_endpoint: ['#pollinations_endpoint', 'pollinations_endpoint', false, true],
    custom_url: ['#custom_api_url_text', 'custom_url', false, true],
    custom_include_body: ['#custom_include_body', 'custom_include_body', false, true],
    custom_exclude_body: ['#custom_exclude_body', 'custom_exclude_body', false, true],
    custom_include_headers: ['#custom_include_headers', 'custom_include_headers', false, true],
    custom_prompt_post_processing: ['#custom_prompt_post_processing', 'custom_prompt_post_processing', false, true],
    zai_endpoint: ['#zai_endpoint', 'zai_endpoint', false, true],
    workers_ai_account_id: ['#workers_ai_account_id', 'workers_ai_account_id', false, true],
    openai_max_context: ['#openai_max_context', 'openai_max_context', false, false],
    openai_token_limit_parameter: ['#openai_token_limit_parameter', 'openai_token_limit_parameter', false, true],
    openai_max_tokens: ['#openai_max_tokens', 'openai_max_tokens', false, false],
    names_behavior: ['#names_behavior', 'names_behavior', false, false],
    send_if_empty: ['#send_if_empty_textarea', 'send_if_empty', false, false],
    impersonation_prompt: ['#impersonation_prompt_textarea', 'impersonation_prompt', false, false],
    new_chat_prompt: ['#newchat_prompt_textarea', 'new_chat_prompt', false, false],
    new_group_chat_prompt: ['#newgroupchat_prompt_textarea', 'new_group_chat_prompt', false, false],
    new_example_chat_prompt: ['#newexamplechat_prompt_textarea', 'new_example_chat_prompt', false, false],
    continue_nudge_prompt: ['#continue_nudge_prompt_textarea', 'continue_nudge_prompt', false, false],
    reverse_proxy: ['#openai_reverse_proxy', 'reverse_proxy', false, true],
    wi_format: ['#wi_format_textarea', 'wi_format', false, false],
    scenario_format: ['#scenario_format_textarea', 'scenario_format', false, false],
    personality_format: ['#personality_format_textarea', 'personality_format', false, false],
    group_nudge_prompt: ['#group_nudge_prompt_textarea', 'group_nudge_prompt', false, false],
    stream_openai: ['#stream_toggle', 'stream_openai', true, false],
    prompts: ['', 'prompts', false, false],
    prompt_order: ['', 'prompt_order', false, false],
    show_external_models: ['#openai_show_external_models', 'show_external_models', true, true],
    proxy_password: ['#openai_proxy_access_key', 'proxy_password', false, true],
    assistant_prefill: ['#claude_assistant_prefill', 'assistant_prefill', false, false],
    assistant_impersonation: ['#claude_assistant_impersonation', 'assistant_impersonation', false, false],
    use_sysprompt: ['#use_sysprompt', 'use_sysprompt', true, false],
    vertexai_auth_mode: ['#vertexai_auth_mode', 'vertexai_auth_mode', false, true],
    vertexai_region: ['#vertexai_region', 'vertexai_region', false, true],
    vertexai_express_project_id: ['#vertexai_express_project_id', 'vertexai_express_project_id', false, true],
    squash_system_messages: ['#squash_system_messages', 'squash_system_messages', true, false],
    media_inlining: ['#openai_media_inlining', 'media_inlining', true, false],
    inline_image_quality: ['#openai_inline_image_quality', 'inline_image_quality', false, false],
    continue_prefill: ['#continue_prefill', 'continue_prefill', true, false],
    continue_postfix: ['#continue_postfix', 'continue_postfix', false, false],
    function_calling: ['#openai_function_calling', 'function_calling', true, false],
    tool_call_recurse_limit: ['#tool_call_recurse_limit', 'tool_call_recurse_limit', false, false],
    show_thoughts: ['#openai_show_thoughts', 'show_thoughts', true, false],
    reasoning_effort: ['#openai_reasoning_effort', 'reasoning_effort', false, false],
    verbosity: ['#openai_verbosity', 'verbosity', false, false],
    enable_web_search: ['#openai_enable_web_search', 'enable_web_search', true, false],
    seed: ['#seed_openai', 'seed', false, false],
    n: ['#n_openai', 'n', false, false],
    bypass_status_check: ['#openai_bypass_status_check', 'bypass_status_check', true, true],
    request_images: ['#openai_request_images', 'request_images', true, false],
    request_image_aspect_ratio: ['#request_image_aspect_ratio', 'request_image_aspect_ratio', false, false],
    request_image_resolution: ['#request_image_resolution', 'request_image_resolution', false, false],
    azure_base_url: ['#azure_base_url', 'azure_base_url', false, true],
    azure_deployment_name: ['#azure_deployment_name', 'azure_deployment_name', false, true],
    azure_api_version: ['#azure_api_version', 'azure_api_version', false, true],
    extensions: ['#NULL_SELECTOR', 'extensions', false, false],
};

for (const source of Object.values(chat_completion_sources)) {
    const key = modelSetting(source);
    const selector = source === chat_completion_sources.CUSTOM ? '#custom_model_id' : modelSelector(source);
    settingsToUpdate[key] = [selector, key, false, true];
}

const oai_settings = structuredClone(default_settings);

export let proxies = [
    {
        name: 'None',
        url: '',
        password: '',
    },
];
export let selected_proxy = proxies[0];

export let openai_setting_names;
export let openai_settings;

/** @type {import('./PromptManager.js').PromptManager} */
export let promptManager = null;

async function validateReverseProxy() {
    if (!oai_settings.reverse_proxy) {
        return;
    }

    try {
        new URL(oai_settings.reverse_proxy);
    } catch (err) {
        toastr.error(t`Entered reverse proxy address is not a valid URL`);
        setOnlineStatus('no_connection');
        resultCheckStatus();
        throw err;
    }
    const rememberKey = `Proxy_SkipConfirm_${getStringHash(oai_settings.reverse_proxy)}`;
    const skipConfirm = accountStorage.getItem(rememberKey) === 'true';

    const confirmation =
        skipConfirm ||
        (await Popup.show.confirm(
            t`Connecting To Proxy`,
            await renderTemplateAsync('proxyConnectionWarning', {
                proxyURL: DOMPurify.sanitize(oai_settings.reverse_proxy),
            }),
        ));

    if (!confirmation) {
        toastr.error(t`Update or remove your reverse proxy settings.`);
        setOnlineStatus('no_connection');
        resultCheckStatus();
        throw new Error('Proxy connection denied.');
    }

    accountStorage.setItem(rememberKey, String(true));
}

const historyContext = {
    settings: oai_settings,
    get name1() {
        return name1;
    },
    get name2() {
        return name2;
    },
    get selectedGroup() {
        return selected_group;
    },
    get narrator() {
        return system_message_types.NARRATOR;
    },
    getChatCompletionModel,
    getGroupNames,
    getMediaDisplay,
    getMediaIndex,
};

/** @param {ChatMessage[]} chat */
function setOpenAIMessages(chat) {
    return formatChatHistory(chat, historyContext);
}

function setOpenAIMessageExamples(examples) {
    return formatChatExamples(examples, historyContext);
}

/**
 * One-time setup for prompt manager module.
 *
 * @param openAiSettings
 * @returns {PromptManager|null}
 */
function setupChatCompletionPromptManager(openAiSettings) {
    // Do not set up prompt manager more than once
    if (promptManager) {
        promptManager.render(false);
        return promptManager;
    }

    promptManager = new PromptManager();

    const configuration = {
        prefix: 'completion_',
        containerIdentifier: 'completion_prompt_manager',
        listIdentifier: 'completion_prompt_manager_list',
        toggleDisabled: [],
        sortableDelay: getSortableDelay(),
        defaultPrompts: {
            main: default_main_prompt,
            nsfw: default_nsfw_prompt,
            jailbreak: default_jailbreak_prompt,
            enhanceDefinitions: default_enhance_definitions_prompt,
        },
        promptOrder: {
            strategy: 'global',
            dummyId: 100001,
        },
    };

    promptManager.saveServiceSettings = () => {
        saveSettingsDebounced();
        return new Promise((resolve) => eventSource.once(event_types.SETTINGS_UPDATED, resolve));
    };

    promptManager.tryGenerate = () => {
        if (characters[this_chid]) {
            return Generate('normal', {}, true);
        } else {
            return Promise.resolve();
        }
    };

    promptManager.init(configuration, openAiSettings);
    promptManager.render(false);

    return promptManager;
}

export function parseExampleIntoIndividual(messageExampleString, appendNamesForGroup = true) {
    return parseChatExample(messageExampleString, historyContext, appendNamesForGroup);
}

export function formatWorldInfo(value, { wiFormat = null } = {}) {
    return formatLore(value, oai_settings, stringFormat, wiFormat);
}

const promptParts = new WeakMap();
const messageTypes = createChatCompletionTypes({
    settings: oai_settings,
    defaultImageQuality: default_settings.inline_image_quality,
    messageTokens,
    getInputBudget,
    promptParts,
    fetchMedia: (url, options) => fetch(url, options),
    isDataURL,
    getBase64Async,
    createThumbnail,
    getImageSizeFromDataURL,
    getAudioDurationFromDataURL,
    getVideoDurationFromDataURL,
});
const { Message, MessageCollection, ChatCompletion } = messageTypes;

// Thrown when a character name is invalid
class InvalidCharacterNameError extends Error {
    constructor(identifier = '') {
        super(`Invalid character name. Message: ${identifier}`);
        this.name = 'InvalidCharacterName';
    }
}

function reportPromptError(error, chatCompletion, dryRun) {
    if (error instanceof TokenBudgetExceededError) {
        promptManager.error = error.message;
        if (!dryRun) toastr.error(error.message, undefined, { escapeHtml: true });
    } else if (error instanceof InvalidCharacterNameError) {
        toastr.warning(t`An error occurred while counting tokens: Invalid character name`);
        chatCompletion.log('Invalid character name');
        promptManager.error = t`The name of at least one character contained whitespaces or special characters. Please check your user and character name.`;
    } else {
        toastr.error(
            t`An unknown error occurred while counting tokens. Further information may be available in console.`,
        );
        chatCompletion.log('----- Unexpected error while preparing prompts -----');
        chatCompletion.log(error);
        chatCompletion.log(error.stack);
        chatCompletion.log('----------------------------------------------------');
    }
}

// Return the builder's promise directly. An extra await here would delay the caller after prompt-ready.
export function prepareOpenAIMessages(content, dryRun) {
    return buildChatCompletion(content, dryRun, {
        settings: oai_settings,
        powerUser: power_user,
        promptManager,
        messageTypes,
        get selectedGroup() {
            return selected_group;
        },
        get personaInPrompt() {
            return persona_description_positions.IN_PROMPT;
        },
        substituteParams,
        substituteParamsExtended,
        stringFormat,
        getExtensionPromptMaxDepth,
        getExtensionPrompt,
        isImageInliningSupported,
        isVideoInliningSupported,
        isAudioInliningSupported,
        toolManager: ToolManager,
        requestTokens,
        messageTokens,
        onError: reportPromptError,
        render: () => promptManager.render(false),
        onPromptReady: (data) => eventSource.emit(event_types.CHAT_COMPLETION_PROMPT_READY, data),
        setMessageCount: (count) => {
            openai_messages_count = count;
        },
    });
}

/**
 * Extracts a human-readable message from a Chat Completion error response.
 * Providers can return an error object without a message field, or the error as
 * a plain string. statusText is only used for non-2xx responses, since for an
 * HTTP 200 carrying an error payload it is just "OK" (#5647).
 * @param {object} data Parsed response body
 * @param {Response} response Fetch response
 * @returns {string} Error message to display and throw
 */
export function getChatCompletionErrorMessage(data, response) {
    const error = data?.error ?? data?.detail?.error;
    const message = typeof error === 'string' ? error : error?.message || error?.code || error?.type;
    return String(
        message ||
            data?.message ||
            (typeof data?.detail === 'string' && data.detail) ||
            (typeof data === 'string' && data) ||
            (!response.ok && response.statusText) ||
            t`Unknown error`,
    );
}

/**
 * Handles errors during streaming requests.
 * @param {Response} response
 * @param {string} decoded - response text or decoded stream data
 * @param {object} [options]
 * @param {boolean?} [options.quiet=false] Suppress toast messages
 */
export function tryParseStreamingError(response, decoded, { quiet = false } = {}) {
    let data;
    try {
        data = JSON.parse(decoded);
    } catch {
        if (response.ok) return;
        data = decoded;
    }
    checkQuotaError(data, { quiet });
    checkModerationError(data, { quiet });
    if (!response.ok || data?.error || data?.detail || typeof data?.message === 'string') {
        const message = getChatCompletionErrorMessage(data, response);
        if (!quiet) toastr.error(message, 'Chat Completion API', { escapeHtml: true });
        throw new Error(message);
    }
}

/**
 * Checks if the response contains a quota error and displays a popup if it does.
 * @param data
 * @param {object} [options]
 * @param {boolean?} [options.quiet=false] Suppress toast messages
 * @returns {void}
 * @throws {object} - response JSON
 */
function checkQuotaError(data, { quiet = false } = {}) {
    if (!data) {
        return;
    }

    if (data.quota_error) {
        if (!quiet && data.error?.message) toastr.error(data.error.message, 'Quota exceeded', { escapeHtml: true });
        !quiet && renderTemplateAsync('quotaError').then((html) => Popup.show.text('Quota Error', html));

        throw new Error(data.error?.message || data.message || 'Quota exceeded');
    }
}

/**
 * @param {any} data
 * @param {object} [options]
 * @param {boolean?} [options.quiet=false] Suppress toast messages
 */
function checkModerationError(data, { quiet = false } = {}) {
    const moderationError = data?.error?.message?.includes('requires moderation');
    if (moderationError && !quiet) {
        const moderationReason = `Reasons: ${data?.error?.metadata?.reasons?.join(', ') ?? '(N/A)'}`;
        const flaggedText = data?.error?.metadata?.flagged_input ?? '(N/A)';
        toastr.info(flaggedText, moderationReason, { timeOut: 10000 });
    }
}

/**
 * Gets the API model for the selected chat completion source.
 * @param {ChatCompletionSettings} settings Chat completion settings
 * @returns {string|null} Model sent to the provider, or null for the OpenRouter website choice
 */
export function getChatCompletionModel(settings = null) {
    settings ??= oai_settings;
    return requestModelForSettings(settings);
}

function getOpenRouterModelTemplate(option) {
    const model = model_list.find((x) => x.id === option?.element?.value);

    if (!option.id || !model) {
        return option.text;
    }

    let tokens_dollar = Number(1 / (1000 * model.pricing?.prompt));
    let tokens_rounded = (Math.round(tokens_dollar * 1000) / 1000).toFixed(0);

    const price = 0 === Number(model.pricing?.prompt) ? 'Free' : `${tokens_rounded}k t/$ `;

    return $(`
        <div class="flex-container flexFlowColumn" title="${DOMPurify.sanitize(model.id)}">
            <div><strong>${DOMPurify.sanitize(model.name)}</strong> | ${model.context_length} ctx | <small>${price}</small></div>
        </div>
    `);
}

function calculateOpenRouterCost() {
    if (oai_settings.chat_completion_source !== chat_completion_sources.OPENROUTER) {
        return;
    }

    let cost = 'Unknown';
    const model = model_list.find((x) => x.id === oai_settings.openrouter_model);

    if (model?.pricing) {
        const completionCost = Number(model.pricing.completion);
        const promptCost = Number(model.pricing.prompt);
        const completionTokens = oai_settings.openai_max_tokens;
        const promptTokens = oai_settings.openai_max_context - completionTokens;
        const totalCost = completionCost * completionTokens + promptCost * promptTokens;
        if (!isNaN(totalCost)) {
            cost = '$' + totalCost.toFixed(3);
        }
    }

    if (oai_settings.enable_web_search) {
        const webSearchCost = (0.02).toFixed(2);
        cost = t`${cost} + $${webSearchCost}`;
    }

    $('#openrouter_max_prompt_cost').text(cost);
}

function getElectronHubModelTemplate(option) {
    const model = model_list.find((x) => x.id === option?.element?.value);

    if (!option.id || !model) {
        return option.text;
    }

    const inputPrice = model.pricing?.input;
    const outputPrice = model.pricing?.output;
    const price = inputPrice && outputPrice ? `$${inputPrice}/$${outputPrice} in/out Mtoken` : 'Unknown';

    const visionIcon = model.metadata?.vision
        ? '<i class="fa-solid fa-eye fa-sm" title="This model supports vision"></i>'
        : '';
    const reasoningIcon = model.metadata?.reasoning
        ? '<i class="fa-solid fa-brain fa-sm" title="This model supports reasoning"></i>'
        : '';
    const toolCallsIcon = model.metadata?.function_call
        ? '<i class="fa-solid fa-wrench fa-sm" title="This model supports function tools"></i>'
        : '';
    const premiumIcon = model?.premium_model
        ? '<i class="fa-solid fa-crown fa-sm" title="This model requires a subscription"></i>'
        : '';

    const iconsContainer = document.createElement('span');
    iconsContainer.insertAdjacentHTML('beforeend', visionIcon);
    iconsContainer.insertAdjacentHTML('beforeend', reasoningIcon);
    iconsContainer.insertAdjacentHTML('beforeend', toolCallsIcon);
    iconsContainer.insertAdjacentHTML('beforeend', premiumIcon);

    const capabilities = iconsContainer.children.length ? ` | ${iconsContainer.innerHTML}` : '';

    return $(`
        <div class="flex-container alignItemsBaseline" title="${DOMPurify.sanitize(model.id)}">
            <strong>${DOMPurify.sanitize(model.name)}</strong> | ${model.tokens} ctx | <small>${price}</small>${capabilities}
        </div>
    `);
}

function calculateElectronHubCost() {
    if (oai_settings.chat_completion_source !== chat_completion_sources.ELECTRONHUB) {
        return;
    }

    let cost = 'Unknown';
    const model = model_list.find((x) => x.id === oai_settings.electronhub_model);

    if (model?.pricing) {
        const outputCost = Number(model.pricing.output / 1000000);
        const inputCost = Number(model.pricing.input / 1000000);
        const outputTokens = oai_settings.openai_max_tokens;
        const inputTokens = oai_settings.openai_max_context - outputTokens;
        const totalCost = outputCost * outputTokens + inputCost * inputTokens;
        if (!isNaN(totalCost)) {
            cost = '$' + totalCost.toFixed(4);
        }
    }

    $('#electronhub_max_prompt_cost').text(cost);
}

function getChutesModelTemplate(option) {
    const model = model_list.find((x) => x.id === option?.element?.value);

    if (!option.id || !model) {
        return option.text;
    }

    const inputPrice = model.pricing?.input;
    const outputPrice = model.pricing?.output;

    let price = 'Unknown';
    if (inputPrice !== undefined && outputPrice !== undefined) {
        // Check if both prices are 0 (free model)
        if (inputPrice === 0 && outputPrice === 0) {
            price = 'Free';
        } else {
            price = `$${inputPrice}/$${outputPrice} in/out Mtoken`;
        }
    }

    const contextLength = model.context_length || model.max_model_len || 'Unknown';
    const visionIcon = model.input_modalities?.includes('image')
        ? '<i class="fa-solid fa-eye fa-sm" title="This model supports vision"></i>'
        : '';
    const reasoningIcon = model.supported_features?.includes('reasoning')
        ? '<i class="fa-solid fa-brain fa-sm" title="This model supports reasoning"></i>'
        : '';
    const toolCallsIcon = model.supported_features?.includes('structured_outputs')
        ? '<i class="fa-solid fa-wrench fa-sm" title="This model supports function tools"></i>'
        : '';

    const iconsContainer = document.createElement('span');
    iconsContainer.insertAdjacentHTML('beforeend', visionIcon);
    iconsContainer.insertAdjacentHTML('beforeend', reasoningIcon);
    iconsContainer.insertAdjacentHTML('beforeend', toolCallsIcon);

    const capabilities = iconsContainer.children.length ? ` | ${iconsContainer.innerHTML}` : '';

    return $(`
        <div class="flex-container alignItemsBaseline" title="${DOMPurify.sanitize(model.id)}">
            <strong>${DOMPurify.sanitize(model.id)}</strong> | ${contextLength} ctx | <small>${price}</small>${capabilities}
        </div>
    `);
}

function calculateChutesCost() {
    if (oai_settings.chat_completion_source !== chat_completion_sources.CHUTES) {
        return;
    }

    let cost = 'Unknown';
    const model = model_list.find((x) => x.id === oai_settings.chutes_model);

    if (model?.pricing) {
        const outputPrice = model.pricing?.output;
        const inputPrice = model.pricing?.input;

        if (outputPrice !== undefined && inputPrice !== undefined) {
            const outputCost = Number(outputPrice / 1000000);
            const inputCost = Number(inputPrice / 1000000);
            const outputTokens = oai_settings.openai_max_tokens;
            const inputTokens = oai_settings.openai_max_context - outputTokens;
            const totalCost = outputCost * outputTokens + inputCost * inputTokens;
            if (!isNaN(totalCost)) {
                cost = '$' + totalCost.toFixed(4);
            }
        }
    }

    $('#chutes_max_prompt_cost').text(cost);
}

function getNanoGptModelTemplate(option) {
    const model = model_list.find((x) => x.id === option?.element?.value);

    if (!option.id || !model) {
        return option.text;
    }

    const inputPrice = model.pricing?.prompt;
    const outputPrice = model.pricing?.completion;
    let price = 'Unknown';

    if (inputPrice !== undefined && outputPrice !== undefined) {
        if (inputPrice === 0 && outputPrice === 0) {
            price = 'Free';
        } else {
            price = `$${Math.round(inputPrice * 100) / 100}/$${Math.round(outputPrice * 100) / 100} in/out Mtoken`;
        }
    }

    const visionIcon = model.capabilities?.vision
        ? '<i class="fa-solid fa-eye fa-sm" title="This model supports vision"></i>'
        : '';
    const reasoningIcon = model.capabilities?.reasoning
        ? '<i class="fa-solid fa-brain fa-sm" title="This model supports reasoning"></i>'
        : '';
    const toolCallsIcon = model.capabilities?.tool_calling
        ? '<i class="fa-solid fa-wrench fa-sm" title="This model supports tool calling"></i>'
        : '';

    let subHtml = '';
    const sub = model.subscription;

    if (sub) {
        if (sub.included) {
            let titleText = 'Included in subscription';
            let multiplierText = '';

            if (sub.inputTokenMultiplier && sub.inputTokenMultiplier !== 1) {
                multiplierText = ` (${sub.inputTokenMultiplier}x)`;
                titleText += ` - Input Multiplier: ${sub.inputTokenMultiplier}x`;
            }
            subHtml = ` <small title="${titleText}"><i class="fa-solid fa-crown fa-sm"></i> Sub${multiplierText}</small>`;
        } else if (sub.note) {
            const safeNote = DOMPurify.sanitize(sub.note);
            subHtml = ` <small title="${safeNote}"><i class="fa-solid fa-circle-info fa-sm"></i> Not in Sub</small>`;
        }
    }

    const iconsContainer = document.createElement('span');
    iconsContainer.insertAdjacentHTML('beforeend', visionIcon);
    iconsContainer.insertAdjacentHTML('beforeend', reasoningIcon);
    iconsContainer.insertAdjacentHTML('beforeend', toolCallsIcon);
    iconsContainer.insertAdjacentHTML('beforeend', subHtml);

    const capabilities = iconsContainer.children.length ? ` | ${iconsContainer.innerHTML}` : '';

    const contextLength = model.context_length || 'Unknown';
    const modelName = model.name || model.id;

    return $(`
        <div class="flex-container alignItemsBaseline" title="${DOMPurify.sanitize(model.id)}">
            <strong>${DOMPurify.sanitize(modelName)}</strong> | ${contextLength} ctx | <small>${price}</small>${capabilities}
        </div>
    `);
}

function getAimlapiModelTemplate(option) {
    const model = model_list.find((x) => x.id === option?.element?.value);

    if (!option.id || !model) {
        return option.text;
    }

    const vendor = model.id.split('/')[0];

    return $(`
        <div class="flex-container flexFlowColumn" title="${DOMPurify.sanitize(model.id)}">
            <div><strong>${DOMPurify.sanitize(model.info?.name || model.name || model.id)}</strong> | ${vendor}</div>
        </div>
    `);
}

/** @type {import('#shared/chat-completion-models.js').ModelChoice[]} */
let modelChoices = [];
let hasModelResponse = false;

function modelSelector(source) {
    if (source === chat_completion_sources.AZURE_OPENAI) return '#azure_openai_model';
    return `#model_${source === chat_completion_sources.MAKERSUITE ? 'google' : source}_select`;
}

/** Keep free text in autocomplete even when it isn't in the provider's list. */
export function getModelChoices() {
    const id = selectedModel(oai_settings);
    if (oai_settings.chat_completion_source === chat_completion_sources.CUSTOM && id) {
        return [{ id, text: id, group: '' }, ...modelChoices.filter((choice) => choice.id !== id)];
    }
    return modelChoices;
}

function renderModelChoices(source, choices) {
    const control = document.querySelector(modelSelector(source));
    const options = document.createDocumentFragment();
    let group;
    if (source === chat_completion_sources.CUSTOM) options.append(new Option('None', ''));
    for (const choice of choices) {
        if (choice.group && group?.label !== choice.group) {
            group = document.createElement('optgroup');
            group.label = choice.group;
            options.append(group);
        }
        const parent = choice.group ? group : options;
        parent.append(new Option(choice.text, choice.id));
    }
    if (source === chat_completion_sources.CUSTOM) {
        document.getElementById('model_custom_select_fill').replaceChildren(options.cloneNode(true));
    }
    if (!options.childNodes.length) {
        if (source === chat_completion_sources.AZURE_OPENAI) {
            options.append(new Option(t`Click 'Connect' to fetch model name`, ''));
        } else {
            options.append(new Option(t`-- Connect to the API --`, ''));
        }
    }
    control.replaceChildren(options);
}

/** A response belongs to the active source only. Switching sources starts with its offline choices. */
function refreshModelChoices(data = hasModelResponse ? model_list : null) {
    const source = oai_settings.chat_completion_source;
    if (isRetiredChatSource(source)) return;
    const selection = modelSelection(oai_settings, data, default_settings, t`Use OpenRouter website setting`);
    hasModelResponse = data !== null;
    model_list = selection.models;
    modelChoices = selection.choices;
    renderModelChoices(source, modelChoices);
    applyModel(selection.id);
}

/** Profiles restore an ID, never a fuzzy match. A deployment's reported model is read-only. */
export function restoreProfileModel(id) {
    const source = oai_settings.chat_completion_source;
    if (source === chat_completion_sources.AZURE_OPENAI || isRetiredChatSource(source)) return;
    if (
        source === chat_completion_sources.CUSTOM ||
        (hasModelResponse && modelChoices.some((choice) => choice.id === id))
    ) {
        applyModel(id);
    } else {
        // Resolve an unavailable or pending ID just as we do when loading settings.
        oai_settings[modelSetting(source)] = id;
        refreshModelChoices();
    }
}

/**
 * @param {ChatCompletionSettings} settings
 * @param {string|null} model
 * @param {string} type
 * @param {ChatCompletionMessage[]} messages
 * @param {Parameters<typeof buildGenerationParameters>[5]} [options]
 */
export function createGenerationParameters(settings, model, type, messages, options) {
    return buildGenerationParameters(
        {
            get name1() {
                return name1;
            },
            get name2() {
                return name2;
            },
            get modelList() {
                return model_list;
            },
            get requestTokenProbabilities() {
                return power_user.request_token_probabilities;
            },
            getGroupNames,
            getCurrentChatId,
            getCustomStoppingStrings,
            substituteParams,
            validateReverseProxy,
            clamp,
            toolManager: ToolManager,
        },
        settings,
        model,
        type,
        messages,
        options,
    );
}

/**
 * Send a chat completion request to backend
 * @param {string} type Request type (impersonate, quiet, continue, etc)
 * @param {ChatCompletionMessage[]} messages Array of chat completion messages
 * @param {AbortSignal?} signal Abort signal for request cancellation
 * @param {import('../script.js').AdditionalRequestOptions} options Additional request options
 * @returns {Promise<unknown>}
 * @throws {Error}
 */
async function sendOpenAIRequest(type, messages, signal, { jsonSchema = null, itemized = null, depth = 0 } = {}) {
    if (isRetiredChatSource(oai_settings.chat_completion_source)) throw new Error(retiredSourceNotice);
    // Provide default abort signal
    if (!signal) {
        signal = new AbortController().signal;
    }

    const model = getChatCompletionModel(oai_settings);
    const { generate_data, stream, canMultiSwipe } = await createGenerationParameters(
        oai_settings,
        model,
        type,
        messages,
        { jsonSchema },
    );
    await eventSource.emit(event_types.CHAT_COMPLETION_SETTINGS_READY, generate_data);

    // Historical tool pairs are never marked optional. A live tool
    // continuation has already had side effects and must not retry.
    let canRetry = !depth;

    // Retry only the transport. Re-entering Generate would replay macros,
    // World Info activation, extension hooks and the user's send.
    function retry(message) {
        const parts = generate_data.messages;
        const estimate =
            requestTokens() + parts.reduce((total, part) => total + (promptParts.get(part)?.tokens ?? 0), 0);
        const budget = retryBudget(message, estimate, generate_data.max_tokens ?? generate_data.max_completion_tokens);
        if (budget !== null && canRetry && !signal.aborted) {
            canRetry = false;
            let removed = 0;
            const shorter = parts.filter((part) => {
                const info = promptParts.get(part);
                if (!info?.optional || estimate - removed <= budget) return true;
                removed += info.tokens;
                return false;
            });
            if (removed) {
                generate_data.messages = shorter;
                if (itemized) {
                    itemized.rawPrompt = shorter;
                    itemized.oaiConversationTokens -= removed;
                    itemized.oaiTotalTokens -= removed;
                }
                toastr.info(message, t`Retrying without older messages`, { escapeHtml: true });
                return;
            }
        }
        toastr.error(message, budget === null ? t`API returned an error` : t`Lower the context size and try again`, {
            escapeHtml: true,
        });
        throw new Error(message);
    }

    return request();

    async function request() {
        const usage = trackPromptUsage(generate_data);
        function finish() {
            if (signal.aborted || !usage.tokens) return;
            if (itemized) itemized.reportedPromptTokens = usage.tokens;
            if (!response.headers.has('X-Prompt-Transformed') && usage.learn()) saveSettingsDebounced();
        }

        const generate_url = '/api/backends/chat-completions/generate';
        const response = await fetch(generate_url, {
            method: 'POST',
            body: JSON.stringify(generate_data),
            headers: getRequestHeaders(),
            signal: signal,
        });

        if (!response.ok) {
            const text = await response.text();
            let data;
            try {
                data = JSON.parse(text);
            } catch {
                data = text;
            }
            retry(getChatCompletionErrorMessage(data, response));
            return request();
        }
        if (stream) {
            const eventStream = getEventSourceStream();
            response.body.pipeThrough(eventStream);
            const reader = eventStream.readable.getReader();
            return async function* streamData() {
                let text = '';
                const swipes = [];
                const toolCalls = [];
                const state = { reasoning: '', images: [], signature: '', toolSignatures: {} };
                while (true) {
                    const { done, value } = await reader.read();
                    if (done || value.data === '[DONE]') {
                        finish();
                        return;
                    }
                    const parsed = JSON.parse(value.data);
                    if (parsed.error || parsed.detail || typeof parsed.message === 'string') {
                        await reader.cancel();
                        retry(getChatCompletionErrorMessage(parsed, response));
                        const next = await request();
                        yield* next();
                        return;
                    }

                    usage.read(parsed);
                    if (parsed.usage && parsed.choices?.length === 0) continue;
                    if (canMultiSwipe && Array.isArray(parsed?.choices) && parsed?.choices?.[0]?.index > 0) {
                        const swipeIndex = parsed.choices[0].index - 1;
                        // FIXME: state.reasoning should be an array to support multi-swipe
                        swipes[swipeIndex] =
                            (swipes[swipeIndex] || '') +
                            getStreamingReply(parsed, state, { overrideShowThoughts: false });
                    } else {
                        text += getStreamingReply(parsed, state);
                    }

                    ToolManager.parseToolCalls(toolCalls, parsed, state.toolSignatures);
                    if (
                        text ||
                        state.reasoning ||
                        state.images.length ||
                        swipes.some(Boolean) ||
                        toolCalls.length ||
                        parsed?.choices?.some(
                            (choice) =>
                                choice.delta?.tool_calls ||
                                choice.delta?.function_call ||
                                choice.delta?.reasoning ||
                                choice.delta?.reasoning_content,
                        ) ||
                        parsed?.delta?.thinking ||
                        parsed?.candidates?.some((candidate) => candidate.content?.parts?.length) ||
                        parsed?.content_block?.type === 'tool_use'
                    )
                        canRetry = false;

                    yield {
                        text,
                        swipes: swipes,
                        logprobs: parseChatCompletionLogprobs(parsed),
                        toolCalls: toolCalls,
                        state: state,
                    };
                }
            };
        } else {
            const data = await response.json();

            checkQuotaError(data);
            checkModerationError(data);

            if (data.error || data.detail) {
                retry(getChatCompletionErrorMessage(data, response));
                return request();
            }

            usage.read(data);
            finish();
            if (type !== 'quiet') {
                const logprobs = parseChatCompletionLogprobs(data);
                // Delay is required to allow the active message to be updated to
                // the one we are generating (happens right after sendOpenAIRequest)
                delay(1).then(() => saveLogprobsForActiveMessage(logprobs, null));
            }

            return data;
        }
    }
}

/**
 * Extracts the reply from the response data from a chat completions-like source
 * @param {object} data Response data from the chat completions-like source
 * @param {object} state Additional state to keep track of
 * @param {object} [options] Additional options
 * @param {string?} [options.chatCompletionSource] Chat completion source
 * @param {boolean?} [options.overrideShowThoughts] Override show thoughts
 * @returns {string} The reply extracted from the response data
 */
export function getStreamingReply(data, state, { chatCompletionSource = null, overrideShowThoughts = null } = {}) {
    const chat_completion_source = chatCompletionSource ?? oai_settings.chat_completion_source;
    const show_thoughts = overrideShowThoughts ?? oai_settings.show_thoughts;

    if (chat_completion_source === chat_completion_sources.CLAUDE) {
        if (show_thoughts) {
            state.reasoning += data?.delta?.thinking || '';
        }
        return data?.delta?.text || '';
    } else if (
        [chat_completion_sources.MAKERSUITE, chat_completion_sources.VERTEXAI].includes(chat_completion_source)
    ) {
        let text = '';
        for (const part of data?.candidates?.[0]?.content?.parts ?? []) {
            if (part.inlineData && !part.thought) {
                const image = `data:${part.inlineData.mimeType};base64,${part.inlineData.data}`;
                if (isDataURL(image)) state.images.push(image);
            }
            if (typeof part.text !== 'string') continue;
            if (part.thoughtSignature) state.signature = part.thoughtSignature;
            if (!part.thought) text += part.text;
            else if (show_thoughts) state.reasoning += part.text;
        }
        return text;
    } else if (chat_completion_source === chat_completion_sources.COHERE) {
        return data?.delta?.message?.content?.text || data?.delta?.message?.tool_plan || '';
    } else if (chat_completion_source === chat_completion_sources.DEEPSEEK) {
        if (show_thoughts) {
            state.reasoning +=
                data.choices?.filter((x) => x?.delta?.reasoning_content)?.[0]?.delta?.reasoning_content || '';
        }
        return data.choices?.[0]?.delta?.content || '';
    } else if (chat_completion_source === chat_completion_sources.XAI) {
        if (show_thoughts) {
            state.reasoning +=
                data.choices?.filter((x) => x?.delta?.reasoning_content)?.[0]?.delta?.reasoning_content || '';
        }
        return data.choices?.[0]?.delta?.content || '';
    } else if (chat_completion_source === chat_completion_sources.OPENROUTER) {
        const imageUrls =
            data?.choices?.[0]?.delta?.images?.filter((x) => x.type === 'image_url')?.map((x) => x?.image_url?.url) ||
            [];
        if (Array.isArray(imageUrls) && imageUrls.length > 0) {
            state.images.push(...imageUrls.filter(isDataURL));
        }
        if (show_thoughts) {
            state.reasoning +=
                data.choices?.filter((x) => x?.delta?.reasoning)?.[0]?.delta?.reasoning ??
                data.choices?.filter((x) => x?.delta?.reasoning_content)?.[0]?.delta?.reasoning_content ??
                data.choices?.filter((x) => x?.message?.reasoning)?.[0]?.message?.reasoning ??
                data.choices?.filter((x) => x?.message?.reasoning_content)?.[0]?.message?.reasoning_content ??
                '';
        }
        // Extract thought signatures from OpenRouter streaming.
        const reasoningDetails = [
            ...(data?.choices?.[0]?.delta?.reasoning_details || []),
            ...(data?.choices?.[0]?.message?.reasoning_details || []),
        ];
        reasoningDetails.forEach((detail) => {
            if (detail.type === 'reasoning.encrypted' && detail.data) {
                const isToolLikeId = typeof detail.id === 'string' && /^(tool_|call_)/.test(detail.id);
                if (typeof detail.id === 'string' && detail.id.length > 0) {
                    state.toolSignatures[detail.id] = detail.data;
                }
                if (!isToolLikeId) {
                    state.signature = detail.data;
                }
            }
        });
        return (
            data.choices?.[0]?.delta?.content ?? data.choices?.[0]?.message?.content ?? data.choices?.[0]?.text ?? ''
        );
    } else if (
        [
            chat_completion_sources.CUSTOM,
            chat_completion_sources.POLLINATIONS,
            chat_completion_sources.AIMLAPI,
            chat_completion_sources.MOONSHOT,
            chat_completion_sources.ELECTRONHUB,
            chat_completion_sources.NANOGPT,
            chat_completion_sources.ZAI,
            chat_completion_sources.SILICONFLOW,
            chat_completion_sources.CHUTES,
            chat_completion_sources.WORKERS_AI,
            chat_completion_sources.FIREWORKS,
        ].includes(chat_completion_source)
    ) {
        if (show_thoughts) {
            state.reasoning +=
                data.choices?.filter((x) => x?.delta?.reasoning_content)?.[0]?.delta?.reasoning_content ??
                data.choices?.filter((x) => x?.delta?.reasoning)?.[0]?.delta?.reasoning ??
                '';
        }
        return (
            data.choices?.[0]?.delta?.content ?? data.choices?.[0]?.message?.content ?? data.choices?.[0]?.text ?? ''
        );
    } else if (chat_completion_source === chat_completion_sources.MISTRALAI) {
        if (show_thoughts) {
            state.reasoning +=
                data.choices?.filter((x) => x?.delta?.content?.[0]?.thinking)?.[0]?.delta?.content?.[0]?.thinking?.[0]
                    ?.text || '';
        }
        const content =
            data.choices?.[0]?.delta?.content ?? data.choices?.[0]?.message?.content ?? data.choices?.[0]?.text ?? '';
        return Array.isArray(content)
            ? content
                  .map((x) => x.text)
                  .filter((x) => x)
                  .join('')
            : content;
    } else {
        return (
            data.choices?.[0]?.delta?.content ?? data.choices?.[0]?.message?.content ?? data.choices?.[0]?.text ?? ''
        );
    }
}

/**
 * parseChatCompletionLogprobs converts the response data returned from a chat
 * completions-like source into an array of TokenLogprobs found in the response.
 * @param {Object} data - response data from a chat completions-like source
 * @returns {import('./logprobs.js').TokenLogprobs[] | null} converted logprobs
 */
function parseChatCompletionLogprobs(data) {
    if (!data) {
        return null;
    }

    switch (oai_settings.chat_completion_source) {
        case chat_completion_sources.AIMLAPI:
            return Object.keys(data?.choices?.[0]?.logprobs ?? {}).includes('content')
                ? parseOpenAIChatLogprobs(data.choices[0]?.logprobs)
                : parseOpenAITextLogprobs(data.choices[0]?.logprobs);
        case chat_completion_sources.OPENAI:
        case chat_completion_sources.AZURE_OPENAI:
        case chat_completion_sources.OPENROUTER:
        case chat_completion_sources.DEEPSEEK:
        case chat_completion_sources.XAI:
        case chat_completion_sources.CUSTOM:
        case chat_completion_sources.CHUTES:
            if (!data.choices?.length) {
                return null;
            }
            // OpenAI Text Completion API is treated as a chat completion source
            // by SillyTavern, hence its presence in this function.
            return textCompletionModels.includes(getChatCompletionModel())
                ? parseOpenAITextLogprobs(data.choices[0]?.logprobs)
                : parseOpenAIChatLogprobs(data.choices[0]?.logprobs);
        default:
        // implement other chat completion sources here
    }
    return null;
}

/**
 * parseOpenAIChatLogprobs receives a `logprobs` response from OpenAI's chat
 * completion API and converts into the structure used by the Token Probabilities
 * view.
 * @param {{content: { token: string, logprob: number, top_logprobs: { token: string, logprob: number }[] }[]}} logprobs
 * @returns {import('./logprobs.js').TokenLogprobs[] | null} converted logprobs
 */
function parseOpenAIChatLogprobs(logprobs) {
    const { content } = logprobs ?? {};

    if (!Array.isArray(content)) {
        return null;
    }

    /** @type {(x: { token: string, logprob: number }) => [string, number]} */
    const toTuple = (x) => [x.token, x.logprob];

    return content.map(({ token, logprob, top_logprobs = [] }) => {
        // Add the chosen token to top_logprobs if it's not already there, then
        // convert to a list of [token, logprob] pairs
        const chosenTopToken = top_logprobs.some((top) => token === top.token);
        /** @type {import('./logprobs.js').Candidate[]} */
        const topLogprobs = chosenTopToken
            ? top_logprobs.map(toTuple)
            : [...top_logprobs.map(toTuple), [token, logprob]];
        return { token, topLogprobs };
    });
}

/**
 * parseOpenAITextLogprobs receives a `logprobs` response from OpenAI's text
 * completion API and converts into the structure used by the Token Probabilities
 * view.
 * @param {{tokens: string[], token_logprobs: number[], top_logprobs: { token: string, logprob: number }[][]}} logprobs
 * @returns {import('./logprobs.js').TokenLogprobs[] | null} converted logprobs
 */
function parseOpenAITextLogprobs(logprobs) {
    const { tokens, token_logprobs, top_logprobs } = logprobs ?? {};

    if (!Array.isArray(tokens)) {
        return null;
    }

    return tokens.map((token, i) => {
        // Add the chosen token to top_logprobs if it's not already there, then
        // convert to a list of [token, logprob] pairs
        /** @type {any[]} */
        const topLogprobs = top_logprobs[i] ? Object.entries(top_logprobs[i]) : [];
        const chosenTopToken = topLogprobs.some(([topToken]) => token === topToken);
        if (!chosenTopToken) {
            topLogprobs.push([token, token_logprobs[i]]);
        }
        return { token, topLogprobs };
    });
}

/**
 * Migrate old Chat Completion settings to new format.
 * @param {ChatCompletionSettings} settings Settings to migrate
 */
function migrateChatCompletionSettings(settings) {
    if (
        Object.hasOwn(settings, 'openai_token_limit_parameter') &&
        !['auto', 'max_tokens', 'max_completion_tokens'].includes(settings.openai_token_limit_parameter)
    ) {
        settings.openai_token_limit_parameter = default_settings.openai_token_limit_parameter;
    }
    const migrateMap = [
        {
            oldKey: 'names_in_completion',
            oldValue: true,
            newKey: 'names_behavior',
            newValue: character_names_behavior.COMPLETION,
        },
        {
            oldKey: 'chat_completion_source',
            oldValue: 'palm',
            newKey: 'chat_completion_source',
            newValue: chat_completion_sources.MAKERSUITE,
        },
        {
            oldKey: 'custom_prompt_post_processing',
            oldValue: custom_prompt_post_processing_types.CLAUDE,
            newKey: 'custom_prompt_post_processing',
            newValue: custom_prompt_post_processing_types.MERGE,
        },
        { oldKey: 'ai21_model', oldValue: /^j2-/, newKey: 'ai21_model', newValue: 'jamba-large' },
        {
            oldKey: 'google_model',
            oldValue: 'gemini-3.1-flash-lite-preview',
            newKey: 'google_model',
            newValue: 'gemini-3.1-flash-lite',
        },
        {
            oldKey: 'vertexai_model',
            oldValue: 'gemini-3.1-flash-lite-preview',
            newKey: 'vertexai_model',
            newValue: 'gemini-3.1-flash-lite',
        },
        {
            oldKey: 'google_model',
            oldValue: 'gemini-3.1-flash-image-preview',
            newKey: 'google_model',
            newValue: 'gemini-3.1-flash-image',
        },
        {
            oldKey: 'vertexai_model',
            oldValue: 'gemini-3.1-flash-image-preview',
            newKey: 'vertexai_model',
            newValue: 'gemini-3.1-flash-image',
        },
        {
            oldKey: 'google_model',
            oldValue: 'gemini-3-pro-image-preview',
            newKey: 'google_model',
            newValue: 'gemini-3-pro-image',
        },
        {
            oldKey: 'vertexai_model',
            oldValue: 'gemini-3-pro-image-preview',
            newKey: 'vertexai_model',
            newValue: 'gemini-3-pro-image',
        },
        { oldKey: 'image_inlining', oldValue: false, newKey: 'media_inlining', newValue: false },
        { oldKey: 'image_inlining', oldValue: true, newKey: 'media_inlining', newValue: true },
        { oldKey: 'video_inlining', oldValue: true, newKey: 'media_inlining', newValue: true },
        { oldKey: 'audio_inlining', oldValue: true, newKey: 'media_inlining', newValue: true },
        { oldKey: 'claude_use_sysprompt', oldValue: true, newKey: 'use_sysprompt', newValue: true },
        { oldKey: 'use_makersuite_sysprompt', oldValue: true, newKey: 'use_sysprompt', newValue: true },
        {
            oldKey: 'mistralai_model',
            oldValue: /^(mistral-medium|mistral-small)$/,
            newKey: 'mistralai_model',
            newValue: settings.mistralai_model + '-latest',
        },
        {
            oldKey: 'deepseek_model',
            oldValue: /^deepseek-(chat|reasoner|coder|v4-flash)$/,
            newKey: 'deepseek_model',
            newValue: 'deepseek-flash',
        },
        {
            oldKey: 'openrouter_sort_models',
            oldValue: 'alphabetically',
            newKey: 'sort_models',
            newValue: 'alphabetically',
        },
        {
            oldKey: 'openrouter_sort_models',
            oldValue: 'pricing.prompt',
            newKey: 'sort_models',
            newValue: 'pricing.prompt',
        },
        {
            oldKey: 'openrouter_sort_models',
            oldValue: 'context_length',
            newKey: 'sort_models',
            newValue: 'context_length',
        },
        { oldKey: 'openrouter_group_models', oldValue: true, newKey: 'group_models', newValue: true },
    ];

    for (const migration of migrateMap) {
        if (Object.hasOwn(settings, migration.oldKey)) {
            const shouldMigrate =
                migration.oldValue instanceof RegExp
                    ? migration.oldValue.test(settings[migration.oldKey])
                    : settings[migration.oldKey] === migration.oldValue;
            if (shouldMigrate) {
                settings[migration.newKey] = migration.newValue;
            }
            if (migration.oldKey !== migration.newKey) {
                delete settings[migration.oldKey];
            }
        }
    }
}

/**
 * Load OpenAI settings from backend data
 * @param {string[]} names Preset names
 * @param {object[]} presets Parsed presets in the same order
 * @param {ChatCompletionSettings} settings Saved settings from backend
 */
function loadOpenAISettings(names, presets, settings) {
    openai_settings = presets;
    $('#settings_preset_openai').empty();
    const settingNames = {};
    names.forEach(function (item, i) {
        settingNames[item] = i;
        const option = document.createElement('option');
        option.value = String(i);
        option.text = item;
        $('#settings_preset_openai').append(option);
    });
    openai_setting_names = settingNames;

    migrateChatCompletionSettings(settings);
    for (const source of Object.values(chat_completion_sources)) {
        const choices = offlineModels(source);
        if (choices.length) renderModelChoices(source, choices);
    }

    for (const key of Object.keys(default_settings)) {
        oai_settings[key] = settings[key] ?? default_settings[key];
        const settingToUpdate = Object.values(settingsToUpdate).find(([_, k]) => k === key);
        if (settingToUpdate) {
            const [selector] = settingToUpdate;
            const $element = $(selector);

            if ($element.length === 0) {
                continue;
            }

            if ($element.is('input[type="checkbox"]')) {
                $element.prop('checked', oai_settings[key]);
            } else if ($element.is('select')) {
                $element.val(oai_settings[key]);
                $element.find(`option[value="${CSS.escape(oai_settings[key])}"]`).prop('selected', true);
            } else {
                $element.val(oai_settings[key]);
                if ($element.is('input[type="range"]')) {
                    const id = $element.attr('id');
                    const $counter = $(`input[type="number"][data-for="${id}"]`);
                    if ($counter.length > 0) {
                        $counter.val(Number(oai_settings[key]));
                    }
                }
            }
        }
    }

    $(`#settings_preset_openai option[value="${openai_setting_names[oai_settings.preset_settings_openai]}"]`).prop(
        'selected',
        true,
    );
    $('#bind_preset_to_connection').prop('checked', oai_settings.bind_preset_to_connection);
    $('.reverse_proxy_warning').toggle(oai_settings.reverse_proxy !== '');

    // Don't display Service Account JSON in textarea - it's stored in backend secrets
    $('#vertexai_service_account_json').val('');
    updateVertexAIServiceAccountStatus();

    setNamesBehaviorControls();
    setContinuePostfixControls();
    setToolReasoningControls();
    ToolManager.RECURSE_LIMIT = oai_settings.tool_call_recurse_limit;

    refreshOpenRouterProviders();
    $('#openrouter_quantizations_chat').trigger('change');
    $('#nanogpt_provider').trigger('change');
    if (isRetiredChatSource(oai_settings.chat_completion_source)) {
        $('#chat_completion_source').val('');
        toggleChatCompletionForms();
        toastr.warning(retiredSourceNotice);
    } else {
        $('#chat_completion_source').trigger('change');
    }
}

export function refreshOpenRouterProviders() {
    const order = oai_settings.openrouter_providers;
    const picker = $('#openrouter_providers_chat').val(order);
    // Select2 displays chips in DOM order. Leave the native mobile list alphabetical.
    if (!isMobile()) {
        const selected = /** @type {HTMLOptionElement[]} */ (picker.find('option:selected').get());
        selected.sort((a, b) => order.indexOf(a.value) - order.indexOf(b.value));
        picker.prepend(selected).trigger('change.select2');
    }
    updateOpenRouterProvidersWarning('#openrouter_providers_chat');
}

function setNamesBehaviorControls() {
    switch (oai_settings.names_behavior) {
        case character_names_behavior.NONE:
            $('#character_names_none').prop('checked', true);
            break;
        case character_names_behavior.DEFAULT:
            $('#character_names_default').prop('checked', true);
            break;
        case character_names_behavior.COMPLETION:
            $('#character_names_completion').prop('checked', true);
            break;
        case character_names_behavior.CONTENT:
            $('#character_names_content').prop('checked', true);
            break;
    }

    const checkedItemText = $('input[name="character_names"]:checked ~ span').text().trim();
    $('#character_names_display').text(checkedItemText);
}

function setContinuePostfixControls() {
    switch (oai_settings.continue_postfix) {
        case continue_postfix_types.NONE:
            $('#continue_postfix_none').prop('checked', true);
            break;
        case continue_postfix_types.SPACE:
            $('#continue_postfix_space').prop('checked', true);
            break;
        case continue_postfix_types.NEWLINE:
            $('#continue_postfix_newline').prop('checked', true);
            break;
        case continue_postfix_types.DOUBLE_NEWLINE:
            $('#continue_postfix_double_newline').prop('checked', true);
            break;
        default:
            // Prevent preset value abuse
            oai_settings.continue_postfix = continue_postfix_types.SPACE;
            $('#continue_postfix_space').prop('checked', true);
            break;
    }

    $('#continue_postfix').val(oai_settings.continue_postfix);
    const checkedItemText = $('input[name="continue_postfix"]:checked ~ span').text().trim();
    $('#continue_postfix_display').text(checkedItemText);
}

function setToolReasoningControls() {
    const isEnabled = oai_settings.show_thoughts;
    $('#tool_reasoning_mode').prop('disabled', !isEnabled);
    $('#openrouter_interleaved_thinking_disabled_hint').toggle(!isEnabled);
}

async function getStatusOpen() {
    if (isRetiredChatSource(oai_settings.chat_completion_source)) return resultCheckStatus();
    const { signal } = abortStatusCheck;
    const noValidateSources = [
        chat_completion_sources.CLAUDE,
        chat_completion_sources.AI21,
        chat_completion_sources.VERTEXAI,
        chat_completion_sources.PERPLEXITY,
        chat_completion_sources.ZAI,
        chat_completion_sources.MINIMAX,
    ];
    if (noValidateSources.includes(oai_settings.chat_completion_source)) {
        let status = t`Key saved; press \"Test Message\" to verify.`;
        setOnlineStatus(status);
        updateFeatureSupportFlags();
        return resultCheckStatus();
    }

    if (
        oai_settings.chat_completion_source === chat_completion_sources.CUSTOM &&
        !isValidUrl(oai_settings.custom_url)
    ) {
        console.debug('Invalid endpoint URL of Custom OpenAI API:', oai_settings.custom_url);
        setOnlineStatus(t`Invalid endpoint URL. Requests may fail.`);
        return resultCheckStatus();
    }

    if (
        oai_settings.chat_completion_source === chat_completion_sources.AZURE_OPENAI &&
        !isValidUrl(oai_settings.azure_base_url)
    ) {
        console.debug('Invalid endpoint URL of Azure OpenAI API:', oai_settings.azure_base_url);
        setOnlineStatus(t`Invalid Azure endpoint URL. Requests may fail.`);
        return resultCheckStatus();
    }

    let data = {
        reverse_proxy: oai_settings.reverse_proxy,
        proxy_password: oai_settings.proxy_password,
        chat_completion_source: oai_settings.chat_completion_source,
    };

    const validateProxySources = [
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
    if (oai_settings.reverse_proxy && validateProxySources.includes(oai_settings.chat_completion_source)) {
        await validateReverseProxy();
        if (signal.aborted) return;
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.CUSTOM) {
        data.custom_url = oai_settings.custom_url;
        data.custom_include_headers = substituteParams(oai_settings.custom_include_headers);
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.AZURE_OPENAI) {
        data.azure_base_url = oai_settings.azure_base_url;
        data.azure_deployment_name = oai_settings.azure_deployment_name;
        data.azure_api_version = oai_settings.azure_api_version;
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.SILICONFLOW) {
        data.siliconflow_endpoint = oai_settings.siliconflow_endpoint;
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.MINIMAX) {
        data.minimax_endpoint = oai_settings.minimax_endpoint;
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.WORKERS_AI) {
        data.workers_ai_account_id = oai_settings.workers_ai_account_id;
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.POLLINATIONS) {
        data.pollinations_endpoint = oai_settings.pollinations_endpoint || POLLINATIONS_ENDPOINT.AUTHENTICATED;
    }

    const canBypass =
        (oai_settings.chat_completion_source === chat_completion_sources.OPENAI && oai_settings.bypass_status_check) ||
        oai_settings.chat_completion_source === chat_completion_sources.CUSTOM;
    if (canBypass) {
        setOnlineStatus(t`Status check bypassed`);
    }

    try {
        const response = await fetch('/api/backends/chat-completions/status', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify(data),
            signal,
            cache: 'no-cache',
        });

        if (signal.aborted) return;
        if (!response.ok) {
            await showRequestError(response, 'Connection failed');
            throw new Error(response.statusText);
        }

        const responseData = await response.json();

        if (signal.aborted) return;
        if (
            data.chat_completion_source !== oai_settings.chat_completion_source ||
            data.reverse_proxy !== oai_settings.reverse_proxy ||
            data.proxy_password !== oai_settings.proxy_password
        ) {
            return resultCheckStatus();
        }
        if (Array.isArray(responseData.data)) {
            refreshModelChoices(responseData.data);
        }
        if (!('error' in responseData)) {
            setOnlineStatus(t`Valid`);
        }
        if (responseData.bypass) {
            setOnlineStatus(t`Status check bypassed`);
        }
    } catch (error) {
        if (signal.aborted) return;
        console.error(error);

        if (!canBypass) {
            setOnlineStatus('no_connection');
        }
    }

    updateFeatureSupportFlags();
    return resultCheckStatus();
}

/** The startup preset can be edited without ever going through the change handler. */
function readChatCompletionPreset(name) {
    const preset = structuredClone(openai_settings[openai_setting_names[name]] ?? {});
    migrateChatCompletionSettings(preset);
    const migrated = name !== 'Default' && migratePromptFields(preset, chatCompletionDefaultPrompts.prompts);
    return { preset, migrated };
}

/** Preserve extra fields from the destination, or from the selected preset for a new copy. */
export function getChatCompletionPreset(name) {
    const source = Object.hasOwn(openai_setting_names, name) ? name : oai_settings.preset_settings_openai;
    const { preset } = readChatCompletionPreset(source);
    for (const [presetKey, [, settingsKey]] of Object.entries(settingsToUpdate)) {
        preset[presetKey] = oai_settings[settingsKey];
    }
    return structuredClone(preset);
}

async function saveOpenAIPreset(name, triggerUi = true) {
    if (!(await storeOpenAIPreset(name, getChatCompletionPreset(name), triggerUi))) {
        throw new Error('Failed to save preset');
    }
}

function onImportPresetClick() {
    $('#openai_preset_import_file').trigger('click');
}

async function onPresetImportFileChange(e) {
    const file = e.target.files[0];

    if (!file) {
        return;
    }

    const name = file.name.replace(/\.[^/.]+$/, '');
    const importedFile = await getFileText(file);
    let presetBody;
    e.target.value = '';

    try {
        presetBody = JSON.parse(importedFile);
        removeLogitBias(presetBody);
    } catch (err) {
        toastr.error(t`Invalid file`);
        return;
    }

    const fields = sensitiveFields.filter((field) => presetBody[field]).map((field) => `<b>${field}</b>`);
    const shouldConfirm = fields.length > 0;

    if (shouldConfirm) {
        const textHeader = 'The imported preset contains proxy and/or custom endpoint settings.';
        const textMessage = fields.join('<br>');
        const cancelButton = { text: 'Cancel import', result: POPUP_RESULT.CANCELLED, appendAtEnd: true };
        const popupOptions = { customButtons: [cancelButton], okButton: 'Remove them', cancelButton: 'Import as-is' };
        const popupResult = await Popup.show.confirm(textHeader, textMessage, popupOptions);

        if (popupResult === POPUP_RESULT.CANCELLED) {
            console.log('Import cancelled by user');
            return;
        }

        if (popupResult === POPUP_RESULT.AFFIRMATIVE) {
            sensitiveFields.forEach((field) => delete presetBody[field]);
        }
    }

    if (name in openai_setting_names) {
        const confirm = await callGenericPopup('Preset name already exists. Overwrite?', POPUP_TYPE.CONFIRM);

        if (!confirm) {
            return;
        }
    }

    await eventSource.emit(event_types.OAI_PRESET_IMPORT_READY, { data: presetBody, presetName: name });

    await storeOpenAIPreset(name, presetBody, true);
}

/**
 * Store either an imported preset or the current settings, and update the picker only after a successful save.
 * @param {string} name
 * @param {object} presetBody
 * @param {boolean} triggerUi
 */
async function storeOpenAIPreset(name, presetBody, triggerUi) {
    const savePresetSettings = await fetch('/api/presets/save', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({
            apiId: 'openai',
            name: name,
            preset: presetBody,
        }),
    });

    if (!savePresetSettings.ok) {
        const title = t`Failed to save preset`;
        if (!(await showRequestError(savePresetSettings, title))) toastr.error(title);
        return false;
    }

    const data = await savePresetSettings.json();

    if (Object.hasOwn(openai_setting_names, data.name)) {
        const value = openai_setting_names[data.name];
        openai_settings[value] = presetBody;
        if (!triggerUi) return true;
        oai_settings.preset_settings_openai = data.name;
        $(`#settings_preset_openai option[value="${value}"]`).prop('selected', true);
        $('#settings_preset_openai').trigger('change');
    } else {
        openai_settings.push(presetBody);
        openai_setting_names[data.name] = openai_settings.length - 1;
        const option = document.createElement('option');
        option.selected = true;
        option.value = String(openai_settings.length - 1);
        option.innerText = data.name;
        if (triggerUi) $('#settings_preset_openai').append(option).trigger('change');
    }
    return true;
}

async function onExportPresetClick() {
    if (!oai_settings.preset_settings_openai) {
        toastr.error(t`No preset selected`);
        return;
    }

    const preset = structuredClone(openai_settings[openai_setting_names[oai_settings.preset_settings_openai]]);

    const fieldValues = sensitiveFields
        .filter((field) => preset[field])
        .map((field) => `<b>${field}</b>: <code>${preset[field]}</code>`);
    if (fieldValues.length > 0) {
        const textHeader = t`Your preset contains proxy and/or custom endpoint settings.`;
        const textMessage =
            '<div>' +
            t`Do you want to remove these fields before exporting?` +
            `</div><br>${DOMPurify.sanitize(fieldValues.join('<br>'))}`;
        const cancelButton = { text: 'Cancel', result: POPUP_RESULT.CANCELLED, appendAtEnd: true };
        const popupOptions = { customButtons: [cancelButton] };
        const popupResult = await Popup.show.confirm(textHeader, textMessage, popupOptions);

        if (popupResult === POPUP_RESULT.CANCELLED) {
            console.log('Export cancelled by user');
            return;
        }

        if (popupResult === POPUP_RESULT.AFFIRMATIVE) {
            sensitiveFields.forEach((field) => delete preset[field]);
        }
    }

    const exportConnectionTemplate = $(await renderTemplateAsync('exportPreset'));
    await new Popup(exportConnectionTemplate, POPUP_TYPE.TEXT).show();

    const removeConnectionData =
        exportConnectionTemplate.find('input[name="export_connection_data"]:checked').val() === 'false';
    if (removeConnectionData) {
        // Imported presets can retain connection fields outside settingsToUpdate.
        delete preset.cometapi_model;
        delete preset.additional_parameters;
        for (const [, [, settingName, , isConnection]] of Object.entries(settingsToUpdate)) {
            if (isConnection) {
                delete preset[settingName];
            }
        }
    }

    await eventSource.emit(event_types.OAI_PRESET_EXPORT_READY, preset);
    const presetJsonString = JSON.stringify(preset, null, 4);
    const presetFileName = `${oai_settings.preset_settings_openai}.json`;
    download(presetJsonString, presetFileName, 'application/json');
}

async function onDeletePresetClick() {
    const confirm = await callGenericPopup(
        t`Delete the preset? This action is irreversible and your current settings will be overwritten.`,
        POPUP_TYPE.CONFIRM,
    );

    if (!confirm) {
        return;
    }

    const nameToDelete = oai_settings.preset_settings_openai;
    const value = openai_setting_names[oai_settings.preset_settings_openai];
    $(`#settings_preset_openai option[value="${value}"]`).remove();
    delete openai_setting_names[oai_settings.preset_settings_openai];
    oai_settings.preset_settings_openai = null;

    if (Object.keys(openai_setting_names).length) {
        oai_settings.preset_settings_openai = Object.keys(openai_setting_names)[0];
        const newValue = openai_setting_names[oai_settings.preset_settings_openai];
        $(`#settings_preset_openai option[value="${newValue}"]`).prop('selected', true);
        $('#settings_preset_openai').trigger('change');
    }

    const response = await fetch('/api/presets/delete', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({ apiId: 'openai', name: nameToDelete }),
    });

    if (!response.ok) {
        toastr.warning(t`Preset was not deleted from server`);
    } else {
        toastr.success(t`Preset deleted`);
        await eventSource.emit(event_types.PRESET_DELETED, { apiId: 'openai', name: nameToDelete });
    }

    saveSettingsDebounced();
}

/**
 * Promise that resolves when the most recently started preset application has fully completed.
 * The change handler applies settings asynchronously, so programmatic preset
 * switches (e.g. /preset, connection profiles) must await this to sequence follow-up commands
 * such as /api and /model correctly.
 * @type {Promise<void>}
 */
let presetApplicationPromise = Promise.resolve();

/**
 * Gets a promise that resolves when the currently pending preset application completes.
 * @returns {Promise<void>} Promise that resolves when the preset is fully applied.
 */
export function getPresetApplicationPromise() {
    return presetApplicationPromise;
}

// Load OpenAI preset settings
function onSettingsPresetChange() {
    const presetName = $('#settings_preset_openai').find(':selected').text();
    oai_settings.preset_settings_openai = presetName;

    const { preset, migrated } = readChatCompletionPreset(presetName);

    const updateInput = (selector, value) => $(selector).val(value).trigger('input', { source: 'preset' });
    const updateCheckbox = (selector, value) =>
        $(selector).prop('checked', value).trigger('input', { source: 'preset' });

    // A migrated preset already uses the on-disk keys (e.g. temperature, not temp_openai).
    if (migrated) {
        void storeOpenAIPreset(presetName, structuredClone(preset), false);
    }

    presetApplicationPromise = Promise.resolve().then(async () => {
        const retired = isRetiredChatSource(preset.chat_completion_source);
        const bindConnection = oai_settings.bind_preset_to_connection && !retired;
        if (oai_settings.bind_preset_to_connection && retired) {
            toastr.warning('This preset uses CometAPI, which was removed. Your connection settings are unchanged.');
        }
        for (const [key, [selector, setting, isCheckbox, isConnection]] of Object.entries(settingsToUpdate)) {
            // Azure detects the model at Connect. An old preset cannot change the deployment's model.
            if (key === 'azure_openai_model' || (isConnection && !bindConnection)) {
                continue;
            }

            // Extensions don't need UI updates and shouldn't fallback to current settings
            if (key === 'extensions') {
                oai_settings.extensions = preset.extensions || {};
                continue;
            }

            if (preset[key] !== undefined) {
                if (isCheckbox) {
                    updateCheckbox(selector, preset[key]);
                } else {
                    updateInput(selector, preset[key]);
                }
                oai_settings[setting] = preset[key];
            }
        }

        // These cannot be changed via preset if unbound to connection
        if (bindConnection) {
            $('#chat_completion_source').trigger('change');
            refreshOpenRouterProviders();
            $('#openrouter_quantizations_chat').trigger('change');
            $('#nanogpt_provider').trigger('change');
        }

        saveSettingsDebounced();
        await eventSource.emit(event_types.OAI_PRESET_CHANGED_AFTER);
        await eventSource.emit(event_types.PRESET_CHANGED, { apiId: 'openai', name: presetName });
    });
}

export function getInputBudget(response = oai_settings.openai_max_tokens) {
    return inputBudget(oai_settings.openai_max_context, response, modelMaximum(oai_settings, model_list));
}

function updateModelLimits() {
    const source = oai_settings.chat_completion_source;
    const id = selectedModel(oai_settings);
    const model = model_list.find((m) => m.id === id);
    // Keep the slider aligned with the saved context until the provider supplies its limit.
    const provisional = !hasModelResponse && needsModelStatus(source, id);
    const limit = contextSliderMaximum(source, id, model, oai_settings, model_list);
    const maxContext = provisional ? Math.max(limit, oai_settings.openai_max_context) : limit;
    const maxTemp = temperatureMaximum(source, id, model_list);
    $('#openai_max_context_counter').attr('max', maxContext);
    $('#openai_max_context')
        .attr('max', maxContext)
        .val(Math.min(maxContext, oai_settings.openai_max_context))
        .trigger('input');
    $('#temp_openai').attr('max', maxTemp).val(Math.min(maxTemp, oai_settings.temp_openai)).trigger('input');
    const cohere = source === chat_completion_sources.COHERE;
    $('#pres_pen_openai')
        .attr({ max: cohere ? 1 : 2, min: cohere ? 0 : -2 })
        .val(oai_settings.pres_pen_openai)
        .trigger('input');
    $('#freq_pen_openai')
        .attr({ max: cohere ? 1 : 2, min: cohere ? 0 : -2 })
        .val(oai_settings.freq_pen_openai)
        .trigger('input');
}

/** Apply an ID chosen by the control, command, status response or profile. */
export function applyModel(id) {
    const source = oai_settings.chat_completion_source;
    oai_settings[modelSetting(source)] = id;
    if (source === chat_completion_sources.OPENAI) {
        $('#openai_token_limit_parameter').prop('disabled', textCompletionModels.includes(id));
    }
    if (source === chat_completion_sources.CUSTOM) {
        $('#custom_model_id').val(id);
    }
    $(modelSelector(source)).val(id).trigger('change.select2');
    if (hasModelResponse && source === chat_completion_sources.OPENROUTER) {
        syncOpenRouterProvidersForModel(id, '#openrouter_providers_chat');
    } else if (hasModelResponse && source === chat_completion_sources.NANOGPT) {
        syncNanoGptProvidersForModel(id, '#nanogpt_provider');
    }
    updateModelLimits();
    saveSettingsDebounced();
    updateFeatureSupportFlags();
    eventSource.emit(event_types.CHATCOMPLETION_MODEL_CHANGED, id);
}

async function onNewPresetClick() {
    const name = await Popup.show.input(
        t`Preset name:`,
        t`Hint: Use a character/group name to bind preset to a specific chat.`,
        oai_settings.preset_settings_openai,
    );

    if (!name) {
        return;
    }

    await saveOpenAIPreset(name);
}

function updateProxy(url, password, fromPreset = false) {
    const changed = oai_settings.reverse_proxy !== url || oai_settings.proxy_password !== password;
    oai_settings.reverse_proxy = url;
    oai_settings.proxy_password = password;
    $('.reverse_proxy_warning').toggle(!!url);
    if (changed && settingsReady && !fromPreset) {
        cancelStatusCheck('Proxy changed');
        refreshModelChoices(null);
    }
}

async function onConnectButtonClick(e) {
    e.stopPropagation();

    /** @type {Object.<string, {key: string, selector: string, proxy?: boolean, keyless?: boolean}>} */
    const apiSourceConfig = {
        [chat_completion_sources.OPENROUTER]: {
            key: SECRET_KEYS.OPENROUTER,
            selector: '#api_key_openrouter',
            proxy: false,
        },
        [chat_completion_sources.MAKERSUITE]: {
            key: SECRET_KEYS.MAKERSUITE,
            selector: '#api_key_makersuite',
            proxy: true,
        },
        [chat_completion_sources.CLAUDE]: { key: SECRET_KEYS.CLAUDE, selector: '#api_key_claude', proxy: true },
        [chat_completion_sources.OPENAI]: { key: SECRET_KEYS.OPENAI, selector: '#api_key_openai', proxy: true },
        [chat_completion_sources.AI21]: { key: SECRET_KEYS.AI21, selector: '#api_key_ai21', proxy: false },
        [chat_completion_sources.MISTRALAI]: {
            key: SECRET_KEYS.MISTRALAI,
            selector: '#api_key_mistralai',
            proxy: true,
        },
        [chat_completion_sources.CUSTOM]: {
            key: SECRET_KEYS.CUSTOM,
            selector: '#api_key_custom',
            proxy: false,
            keyless: true,
        },
        [chat_completion_sources.COHERE]: { key: SECRET_KEYS.COHERE, selector: '#api_key_cohere', proxy: false },
        [chat_completion_sources.PERPLEXITY]: {
            key: SECRET_KEYS.PERPLEXITY,
            selector: '#api_key_perplexity',
            proxy: false,
        },
        [chat_completion_sources.GROQ]: { key: SECRET_KEYS.GROQ, selector: '#api_key_groq', proxy: false },
        [chat_completion_sources.SILICONFLOW]: {
            key: SECRET_KEYS.SILICONFLOW,
            selector: '#api_key_siliconflow',
            proxy: false,
        },
        [chat_completion_sources.ELECTRONHUB]: {
            key: SECRET_KEYS.ELECTRONHUB,
            selector: '#api_key_electronhub',
            proxy: false,
        },
        [chat_completion_sources.NANOGPT]: { key: SECRET_KEYS.NANOGPT, selector: '#api_key_nanogpt', proxy: false },
        [chat_completion_sources.DEEPSEEK]: { key: SECRET_KEYS.DEEPSEEK, selector: '#api_key_deepseek', proxy: true },
        [chat_completion_sources.XAI]: { key: SECRET_KEYS.XAI, selector: '#api_key_xai', proxy: true },
        [chat_completion_sources.AIMLAPI]: { key: SECRET_KEYS.AIMLAPI, selector: '#api_key_aimlapi', proxy: false },
        [chat_completion_sources.MOONSHOT]: { key: SECRET_KEYS.MOONSHOT, selector: '#api_key_moonshot', proxy: true },
        [chat_completion_sources.FIREWORKS]: {
            key: SECRET_KEYS.FIREWORKS,
            selector: '#api_key_fireworks',
            proxy: false,
        },
        [chat_completion_sources.AZURE_OPENAI]: {
            key: SECRET_KEYS.AZURE_OPENAI,
            selector: '#api_key_azure_openai',
            proxy: false,
        },
        [chat_completion_sources.ZAI]: { key: SECRET_KEYS.ZAI, selector: '#api_key_zai', proxy: true },
        [chat_completion_sources.CHUTES]: { key: SECRET_KEYS.CHUTES, selector: '#api_key_chutes', proxy: false },
        [chat_completion_sources.POLLINATIONS]: {
            key: SECRET_KEYS.POLLINATIONS,
            selector: '#api_key_pollinations',
            proxy: false,
            keyless: oai_settings.pollinations_endpoint === POLLINATIONS_ENDPOINT.ANONYMOUS,
        },
        [chat_completion_sources.WORKERS_AI]: {
            key: SECRET_KEYS.WORKERS_AI,
            selector: '#api_key_workers_ai',
            proxy: false,
        },
        [chat_completion_sources.MINIMAX]: { key: SECRET_KEYS.MINIMAX, selector: '#api_key_minimax', proxy: false },
    };

    // Vertex AI Express version - use API key
    if (oai_settings.vertexai_auth_mode === 'express') {
        apiSourceConfig[chat_completion_sources.VERTEXAI] = {
            key: SECRET_KEYS.VERTEXAI,
            selector: '#api_key_vertexai',
            proxy: true,
        };
    }

    // Vertex AI Full version - use service account
    if (
        oai_settings.chat_completion_source === chat_completion_sources.VERTEXAI &&
        oai_settings.vertexai_auth_mode === 'full'
    ) {
        if (!secret_state[SECRET_KEYS.VERTEXAI_SERVICE_ACCOUNT]) {
            toastr.error(
                t`Service Account JSON is required for Vertex AI full version. Please validate and save your Service Account JSON.`,
            );
            return;
        }
    }

    // Other generic configs
    const config = apiSourceConfig[oai_settings.chat_completion_source];
    if (config) {
        const apiKey = String($(config.selector).val()).trim();
        if (apiKey.length) {
            await writeSecret(config.key, apiKey);
        }

        if (!secret_state[config.key] && (!config.proxy || !oai_settings.reverse_proxy) && !config.keyless) {
            console.log(`No secret key saved for ${oai_settings.chat_completion_source}`);
            return;
        }
    }

    startStatusLoading();
    saveSettingsDebounced();
    await getStatusOpen();
}

export const retiredSourceNotice =
    'CometAPI was removed. Choose another source or set up Custom with your URL, model and key. Your CometAPI settings stay on file.';

function toggleChatCompletionForms() {
    const source = oai_settings.chat_completion_source;
    const retired = isRetiredChatSource(source);
    $('#chat_completion_source_notice')
        .text(retired ? retiredSourceNotice : '')
        .toggle(retired);
    $('#chat_completion_actions, #prompt_post_processing_form').toggle(!retired);
    renderAdditionalParametersSummary();
    if (source === chat_completion_sources.VERTEXAI) {
        toggleVertexAIAuthMode();
    } else if (source === chat_completion_sources.POLLINATIONS) {
        $('#pollinations_key_section').toggle(
            oai_settings.pollinations_endpoint === POLLINATIONS_ENDPOINT.AUTHENTICATED,
        );
    } else if (source === chat_completion_sources.CLAUDE) {
        $('#openai_reverse_proxy').attr('placeholder', 'https://api.anthropic.com/v1');
    } else if (source === chat_completion_sources.OPENAI || source === chat_completion_sources.AZURE_OPENAI) {
        $('#openai_reverse_proxy').attr('placeholder', 'https://api.openai.com/v1');
    }
    refreshModelChoices(null);

    $('[data-source]').each(function () {
        const mode = $(this).data('source-mode');
        const validSources = $(this).data('source').split(',');
        const matchesSource = validSources.includes(oai_settings.chat_completion_source);
        $(this).toggle(mode !== 'except' ? matchesSource : !matchesSource);
    });

    setToolReasoningControls();
}

async function testApiConnection() {
    // Check if the previous request is still in progress
    if (is_send_press) {
        toastr.info(t`Please wait for the previous request to complete.`);
        return;
    }

    try {
        const reply = await sendOpenAIRequest('quiet', [{ role: 'user', content: 'Hi' }], new AbortController().signal);
        console.log(reply);
        toastr.success(t`API connection successful!`);
    } catch (err) {
        toastr.error(t`Could not get a reply from API. Check your connection settings / API key and try again.`);
    }
}

function reconnectOpenAi() {
    // Before settings load, the startup auto-connect decides whether to connect.
    if (!settingsReady) {
        return;
    }

    setOnlineStatus('no_connection');
    resultCheckStatus();
    $('#api_button_openai').trigger('click');
}

function onProxyAccessKeyShowClick() {
    $('#openai_proxy_access_key').toggleClass('masked-secret');
    $(this).toggleClass('fa-eye-slash fa-eye');
}

export function getAdditionalParameters(settings = oai_settings, source = settings.chat_completion_source) {
    return readAdditionalParameters(settings, source);
}

/**
 * Sets the additional parameters of a Chat Completion source. Fields that are not passed keep their value.
 * @param {{include_body?: string, exclude_body?: string, include_headers?: string}} values YAML text per field
 * @param {string} [source] Chat Completion source, defaults to the selected one
 */
export function setAdditionalParameters(values, source = oai_settings.chat_completion_source) {
    const next = { ...getAdditionalParameters(oai_settings, source) };
    for (const field of ADDITIONAL_PARAMETER_FIELDS) {
        if (values[field] !== undefined) next[field] = String(values[field] ?? '');
    }

    if (source === chat_completion_sources.CUSTOM) {
        for (const field of ADDITIONAL_PARAMETER_FIELDS) {
            const key = `custom_${field}`;
            oai_settings[key] = next[field];
        }
    } else {
        if (!oai_settings.additional_parameters || typeof oai_settings.additional_parameters !== 'object')
            oai_settings.additional_parameters = {};
        if (Object.values(next).some(Boolean)) {
            oai_settings.additional_parameters[source] = next;
        } else {
            delete oai_settings.additional_parameters[source];
        }
    }

    renderAdditionalParametersSummary();
    saveSettingsDebounced();
}

/**
 * Counts what a set of additional parameters does, for display.
 * @param {{include_body: string, exclude_body: string, include_headers: string}} parameters YAML text per field
 * @returns {{added: number, removed: number, headers: number, invalid: string[]}} Counts, and the fields that are not valid YAML
 */
function countAdditionalParameters(parameters) {
    const result = { added: 0, removed: 0, headers: 0, invalid: [] };
    const parse = (field) => {
        const text = parameters[field];
        if (!text.trim()) return undefined;
        try {
            return yaml.parse(text);
        } catch {
            result.invalid.push(field);
            return undefined;
        }
    };
    const countKeys = (value) =>
        (Array.isArray(value) ? value : [value])
            .filter((item) => item && typeof item === 'object' && !Array.isArray(item))
            .reduce((count, item) => count + Object.keys(item).length, 0);

    result.added = countKeys(parse('include_body'));
    const removed = parse('exclude_body');
    result.removed = Array.isArray(removed)
        ? removed.length
        : removed && typeof removed === 'object'
          ? Object.keys(removed).length
          : typeof removed === 'string'
            ? 1
            : 0;
    result.headers = countKeys(parse('include_headers'));
    return result;
}

function renderAdditionalParametersSummary() {
    const summary = document.getElementById('additional_parameters_summary');
    const counts = countAdditionalParameters(getAdditionalParameters());
    const parts = [];
    if (counts.added) parts.push(t`body added: ${counts.added}`);
    if (counts.removed) parts.push(t`body removed: ${counts.removed}`);
    if (counts.headers) parts.push(t`headers: ${counts.headers}`);
    if (counts.invalid.length) parts.push(t`invalid YAML, ignored`);
    summary.textContent = parts.join(', ');
    summary.classList.toggle('displayNone', !parts.length || isRetiredChatSource(oai_settings.chat_completion_source));
}

async function onCustomizeParametersClick() {
    const source = oai_settings.chat_completion_source;
    const template = $(await renderTemplateAsync('customEndpointAdditionalParameters'));
    template.find('#additional_parameters_source').text($('#chat_completion_source option:selected').text() || source);
    const current = getAdditionalParameters(oai_settings, source);
    for (const field of ADDITIONAL_PARAMETER_FIELDS) {
        template
            .find(`#custom_${field}`)
            .val(current[field])
            .on('input', function () {
                setAdditionalParameters({ [field]: String($(this).val()) }, source);
            });
    }

    await callGenericPopup(template, POPUP_TYPE.TEXT, '', { wide: true, large: true });
    renderAdditionalParametersSummary();
}

export function applyAdditionalParameters(payload, source, parameters) {
    applyParameters(payload, source, parameters, substituteParams);
}

export function isImageInliningSupported() {
    return supportsImages(oai_settings, model_list);
}

export function isVideoInliningSupported() {
    return supportsVideo(oai_settings, model_list);
}

export function isAudioInliningSupported() {
    return supportsAudio(oai_settings, model_list);
}

export function isReasoningSignatureSupported(settings = oai_settings) {
    return supportsSignature(settings);
}

/**
 * Proxy stuff
 */
export function loadProxyPresets(settings) {
    let proxyPresets = settings.proxies;
    selected_proxy = settings.selected_proxy || selected_proxy;
    if (!Array.isArray(proxyPresets) || proxyPresets.length === 0) {
        proxyPresets = proxies;
    } else {
        proxies = proxyPresets;
    }

    $('#openai_proxy_preset').empty();

    for (const preset of proxyPresets) {
        const option = document.createElement('option');
        option.innerText = preset.name;
        option.value = preset.name;
        option.selected = preset.name === 'None';
        $('#openai_proxy_preset').append(option);
    }
    $('#openai_proxy_preset').val(selected_proxy.name);
    setProxyPreset(selected_proxy.name, selected_proxy.url, selected_proxy.password);
}

function setProxyPreset(name, url, password) {
    const preset = proxies.find((p) => p.name === name);
    if (preset) {
        preset.url = url;
        preset.password = password;
        selected_proxy = preset;
    } else {
        let new_proxy = { name, url, password };
        proxies.push(new_proxy);
        selected_proxy = new_proxy;
    }

    $('#openai_reverse_proxy_name').val(name);
    $('#openai_reverse_proxy').val(url);
    $('#openai_proxy_access_key').val(password);
    updateProxy(url, password);
    reconnectOpenAi();
}

function onProxyPresetChange() {
    const value = String($('#openai_proxy_preset').find(':selected').val());
    const selectedPreset = proxies.find((preset) => preset.name === value);

    if (selectedPreset) {
        setProxyPreset(selectedPreset.name, selectedPreset.url, selectedPreset.password);
    } else {
        console.error(t`Proxy preset '${value}' not found in proxies array.`);
    }
    saveSettingsDebounced();
}

$('#save_proxy').on('click', async function () {
    const presetName = $('#openai_reverse_proxy_name').val();
    const reverseProxy = $('#openai_reverse_proxy').val();
    const proxyPassword = $('#openai_proxy_access_key').val();

    setProxyPreset(presetName, reverseProxy, proxyPassword);
    saveSettingsDebounced();
    toastr.success(t`Proxy Saved`);
    if ($('#openai_proxy_preset').val() !== presetName) {
        const option = document.createElement('option');
        option.text = String(presetName);
        option.value = String(presetName);

        $('#openai_proxy_preset').append(option);
    }
    $('#openai_proxy_preset').val(presetName);
});

$('#delete_proxy').on('click', async function () {
    const presetName = $('#openai_reverse_proxy_name').val();
    const index = proxies.findIndex((preset) => preset.name === presetName);

    if (index !== -1) {
        proxies.splice(index, 1);
        $('#openai_proxy_preset option[value="' + presetName + '"]').remove();

        if (proxies.length > 0) {
            const newIndex = Math.max(0, index - 1);
            selected_proxy = proxies[newIndex];
        } else {
            selected_proxy = { name: 'None', url: '', password: '' };
        }

        $('#openai_reverse_proxy_name').val(selected_proxy.name);
        $('#openai_reverse_proxy').val(selected_proxy.url);
        $('#openai_proxy_access_key').val(selected_proxy.password);
        updateProxy(selected_proxy.url, selected_proxy.password);

        saveSettingsDebounced();
        $('#openai_proxy_preset').val(selected_proxy.name);
        toastr.success(t`Proxy Deleted`);
    } else {
        toastr.error(t`Could not find proxy with name '${presetName}'`);
    }
});

function runProxyCallback(_, value) {
    if (!value) {
        return selected_proxy?.name || '';
    }

    const proxyNames = proxies.map((preset) => preset.name);
    const fuse = new Fuse(proxyNames);
    const result = fuse.search(value);

    if (result.length === 0) {
        toastr.warning(t`Proxy preset '${value}' not found`);
        return '';
    }

    const foundName = result[0].item;
    $('#openai_proxy_preset').val(foundName).trigger('change');
    return foundName;
}

/**
 * Handle Vertex AI authentication mode change
 */
function toggleVertexAIAuthMode() {
    $('#vertexai_form [data-mode]').each(function () {
        $(this).toggle($(this).data('mode') === oai_settings.vertexai_auth_mode);
    });
}

/**
 * Validate Vertex AI service account JSON
 */
async function onVertexAIValidateServiceAccount() {
    const jsonContent = String($('#vertexai_service_account_json').val()).trim();

    if (!jsonContent) {
        toastr.error(t`Please enter Service Account JSON content`);
        return;
    }

    try {
        const serviceAccount = JSON.parse(jsonContent);
        const requiredFields = ['type', 'project_id', 'private_key', 'client_email', 'client_id'];
        const missingFields = requiredFields.filter((field) => !serviceAccount[field]);

        if (missingFields.length > 0) {
            toastr.error(t`Missing required fields: ${missingFields.join(', ')}`);
            updateVertexAIServiceAccountStatus(false, t`Missing fields: ${missingFields.join(', ')}`);
            return;
        }

        if (serviceAccount.type !== 'service_account') {
            toastr.error(t`Invalid service account type. Expected "service_account"`);
            updateVertexAIServiceAccountStatus(false, t`Invalid service account type`);
            return;
        }

        // Save to backend secret storage
        const keyLabel = serviceAccount.client_email || '';
        await writeSecret(SECRET_KEYS.VERTEXAI_SERVICE_ACCOUNT, jsonContent, keyLabel);

        // Show success status
        updateVertexAIServiceAccountStatus(
            true,
            `Project: ${serviceAccount.project_id}, Email: ${serviceAccount.client_email}`,
        );

        toastr.success(t`Service Account JSON is valid and saved securely`);
        saveSettingsDebounced();
    } catch (error) {
        console.error('JSON validation error:', error);
        toastr.error(t`Invalid JSON format`);
        updateVertexAIServiceAccountStatus(false, t`Invalid JSON format`);
    }
}

/**
 * Clear Vertex AI service account JSON
 */
async function onVertexAIClearServiceAccount() {
    $('#vertexai_service_account_json').val('');

    // Clear from backend secret storage
    await writeSecret(SECRET_KEYS.VERTEXAI_SERVICE_ACCOUNT, '');

    updateVertexAIServiceAccountStatus(false);
    toastr.info(t`Service Account JSON cleared`);
    saveSettingsDebounced();
}

/**
 * Handle Vertex AI service account JSON input change
 */
function onVertexAIServiceAccountJsonChange() {
    const jsonContent = String($(this).val()).trim();

    // Autocomplete has been triggered, don't validate if the input is a UUID
    if (isUuid(jsonContent)) {
        return;
    }

    if (jsonContent) {
        // Auto-validate when content is pasted
        try {
            const serviceAccount = JSON.parse(jsonContent);
            const requiredFields = ['type', 'project_id', 'private_key', 'client_email'];
            const hasAllFields = requiredFields.every((field) => serviceAccount[field]);

            if (hasAllFields && serviceAccount.type === 'service_account') {
                updateVertexAIServiceAccountStatus(false, t`JSON appears valid - click "Validate JSON" to save`);
            } else {
                updateVertexAIServiceAccountStatus(false, t`Incomplete or invalid JSON`);
            }
        } catch (error) {
            updateVertexAIServiceAccountStatus(false, t`Invalid JSON format`);
        }
    } else {
        updateVertexAIServiceAccountStatus(false);
    }

    // Don't save settings automatically
    // saveSettingsDebounced();
}

/**
 * Update the Vertex AI service account status display
 * @param {boolean} isValid - Whether the service account is valid
 * @param {string} message - Status message to display
 */
function updateVertexAIServiceAccountStatus(isValid = false, message = '') {
    const statusDiv = $('#vertexai_service_account_status');
    const infoSpan = $('#vertexai_service_account_info');

    // If no explicit message provided, check if we have a saved service account
    if (!message && secret_state[SECRET_KEYS.VERTEXAI_SERVICE_ACCOUNT]) {
        isValid = true;
        message = t`Service Account JSON is saved and ready to use`;
    }

    if (isValid && message) {
        infoSpan.html(`<i class="fa-solid fa-check-circle" style="color: green;"></i> ${message}`);
        statusDiv.show();
    } else if (!isValid && message) {
        infoSpan.html(`<i class="fa-solid fa-exclamation-triangle" style="color: orange;"></i> ${message}`);
        statusDiv.show();
    } else {
        statusDiv.hide();
    }
}

function updateFeatureSupportFlags() {
    const featureFlags = {
        openai_function_calling_supported: ToolManager.isToolCallingSupported(),
        openai_image_inlining_supported: isImageInliningSupported(),
        openai_video_inlining_supported: isVideoInliningSupported(),
        openai_audio_inlining_supported: isAudioInliningSupported(),
    };

    for (const [key, value] of Object.entries(featureFlags)) {
        const element = document.getElementById(key);
        if (element) {
            element.dataset.ccToggle = String(value ?? false);
        }
    }
}

export function initOpenAI() {
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            name: 'proxy',
            callback: runProxyCallback,
            returns: 'current proxy',
            namedArgumentList: [],
            unnamedArgumentList: [
                SlashCommandArgument.fromProps({
                    description: 'name',
                    typeList: [ARGUMENT_TYPE.STRING],
                    isRequired: true,
                    enumProvider: () => proxies.map((preset) => new SlashCommandEnumValue(preset.name, preset.url)),
                }),
            ],
            helpString: 'Sets a proxy preset by name.',
        }),
    );

    $('#test_api_button').on('click', testApiConnection);

    $('#temp_openai').on('input', function () {
        oai_settings.temp_openai = Number($(this).val());
        $('#temp_counter_openai').val(Number($(this).val()).toFixed(2));
        saveSettingsDebounced();
    });

    $('#freq_pen_openai').on('input', function () {
        oai_settings.freq_pen_openai = Number($(this).val());
        $('#freq_pen_counter_openai').val(Number($(this).val()).toFixed(2));
        saveSettingsDebounced();
    });

    $('#pres_pen_openai').on('input', function () {
        oai_settings.pres_pen_openai = Number($(this).val());
        $('#pres_pen_counter_openai').val(Number($(this).val()).toFixed(2));
        saveSettingsDebounced();
    });

    $('#top_p_openai').on('input', function () {
        oai_settings.top_p_openai = Number($(this).val());
        $('#top_p_counter_openai').val(Number($(this).val()).toFixed(2));
        saveSettingsDebounced();
    });

    $('#top_k_openai').on('input', function () {
        oai_settings.top_k_openai = Number($(this).val());
        $('#top_k_counter_openai').val(Number($(this).val()).toFixed(0));
        saveSettingsDebounced();
    });

    $('#top_a_openai').on('input', function () {
        oai_settings.top_a_openai = Number($(this).val());
        $('#top_a_counter_openai').val(Number($(this).val()));
        saveSettingsDebounced();
    });

    $('#min_p_openai').on('input', function () {
        oai_settings.min_p_openai = Number($(this).val());
        $('#min_p_counter_openai').val(Number($(this).val()));
        saveSettingsDebounced();
    });

    $('#repetition_penalty_openai').on('input', function () {
        oai_settings.repetition_penalty_openai = Number($(this).val());
        $('#repetition_penalty_counter_openai').val(Number($(this).val()));
        saveSettingsDebounced();
    });

    $('#openai_max_context').on('input', function () {
        oai_settings.openai_max_context = Number($(this).val());
        $('#openai_max_context_counter').val(`${$(this).val()}`);
        calculateOpenRouterCost();
        calculateElectronHubCost();
        calculateChutesCost();
        saveSettingsDebounced();
    });

    $('#openai_max_tokens').on('input', function () {
        oai_settings.openai_max_tokens = Number($(this).val());
        calculateOpenRouterCost();
        calculateElectronHubCost();
        calculateChutesCost();
        saveSettingsDebounced();
    });

    $('#stream_toggle').on('change', function () {
        oai_settings.stream_openai = !!$('#stream_toggle').prop('checked');
        saveSettingsDebounced();
    });

    $('#use_sysprompt').on('change', function () {
        oai_settings.use_sysprompt = !!$('#use_sysprompt').prop('checked');
        saveSettingsDebounced();
    });

    $('#send_if_empty_textarea').on('input', function () {
        oai_settings.send_if_empty = String($('#send_if_empty_textarea').val());
        saveSettingsDebounced();
    });

    $('#impersonation_prompt_textarea').on('input', function () {
        oai_settings.impersonation_prompt = String($('#impersonation_prompt_textarea').val());
        saveSettingsDebounced();
    });

    $('#newchat_prompt_textarea').on('input', function () {
        oai_settings.new_chat_prompt = String($('#newchat_prompt_textarea').val());
        saveSettingsDebounced();
    });

    $('#newgroupchat_prompt_textarea').on('input', function () {
        oai_settings.new_group_chat_prompt = String($('#newgroupchat_prompt_textarea').val());
        saveSettingsDebounced();
    });

    $('#newexamplechat_prompt_textarea').on('input', function () {
        oai_settings.new_example_chat_prompt = String($('#newexamplechat_prompt_textarea').val());
        saveSettingsDebounced();
    });

    $('#continue_nudge_prompt_textarea').on('input', function () {
        oai_settings.continue_nudge_prompt = String($('#continue_nudge_prompt_textarea').val());
        saveSettingsDebounced();
    });

    $('#wi_format_textarea').on('input', function () {
        oai_settings.wi_format = String($('#wi_format_textarea').val());
        saveSettingsDebounced();
    });

    $('#scenario_format_textarea').on('input', function () {
        oai_settings.scenario_format = String($('#scenario_format_textarea').val());
        saveSettingsDebounced();
    });

    $('#personality_format_textarea').on('input', function () {
        oai_settings.personality_format = String($('#personality_format_textarea').val());
        saveSettingsDebounced();
    });

    $('#group_nudge_prompt_textarea').on('input', function () {
        oai_settings.group_nudge_prompt = String($('#group_nudge_prompt_textarea').val());
        saveSettingsDebounced();
    });

    $('#update_oai_preset').on('click', async function () {
        const name = oai_settings.preset_settings_openai;
        await saveOpenAIPreset(name, false);
        toastr.success(t`Preset updated`);
    });

    $('#impersonation_prompt_restore').on('click', function () {
        oai_settings.impersonation_prompt = default_impersonation_prompt;
        $('#impersonation_prompt_textarea').val(oai_settings.impersonation_prompt);
        saveSettingsDebounced();
    });

    $('#newchat_prompt_restore').on('click', function () {
        oai_settings.new_chat_prompt = default_new_chat_prompt;
        $('#newchat_prompt_textarea').val(oai_settings.new_chat_prompt);
        saveSettingsDebounced();
    });

    $('#newgroupchat_prompt_restore').on('click', function () {
        oai_settings.new_group_chat_prompt = default_new_group_chat_prompt;
        $('#newgroupchat_prompt_textarea').val(oai_settings.new_group_chat_prompt);
        saveSettingsDebounced();
    });

    $('#newexamplechat_prompt_restore').on('click', function () {
        oai_settings.new_example_chat_prompt = default_new_example_chat_prompt;
        $('#newexamplechat_prompt_textarea').val(oai_settings.new_example_chat_prompt);
        saveSettingsDebounced();
    });

    $('#continue_nudge_prompt_restore').on('click', function () {
        oai_settings.continue_nudge_prompt = default_continue_nudge_prompt;
        $('#continue_nudge_prompt_textarea').val(oai_settings.continue_nudge_prompt);
        saveSettingsDebounced();
    });

    $('#wi_format_restore').on('click', function () {
        oai_settings.wi_format = default_wi_format;
        $('#wi_format_textarea').val(oai_settings.wi_format);
        saveSettingsDebounced();
    });

    $('#scenario_format_restore').on('click', function () {
        oai_settings.scenario_format = default_scenario_format;
        $('#scenario_format_textarea').val(oai_settings.scenario_format);
        saveSettingsDebounced();
    });

    $('#personality_format_restore').on('click', function () {
        oai_settings.personality_format = default_personality_format;
        $('#personality_format_textarea').val(oai_settings.personality_format);
        saveSettingsDebounced();
    });

    $('#group_nudge_prompt_restore').on('click', function () {
        oai_settings.group_nudge_prompt = default_group_nudge_prompt;
        $('#group_nudge_prompt_textarea').val(oai_settings.group_nudge_prompt);
        saveSettingsDebounced();
    });

    $('#openai_token_limit_parameter').on('input', function () {
        oai_settings.openai_token_limit_parameter = String($(this).val());
        saveSettingsDebounced();
    });

    $('#openai_bypass_status_check').on('input', function () {
        oai_settings.bypass_status_check = !!$(this).prop('checked');
        getStatusOpen();
        saveSettingsDebounced();
    });

    $('#chat_completion_source').on('change', function () {
        const source = $(this).val();
        if (typeof source !== 'string' || !source) return;
        const replacingRetired = isRetiredChatSource(oai_settings.chat_completion_source);
        cancelStatusCheck('Chat Completion source changed');
        oai_settings.chat_completion_source = source;
        toggleChatCompletionForms();
        saveSettingsDebounced();
        // Give the user a chance to check the saved URL and credentials before connecting.
        if (!replacingRetired) reconnectOpenAi();
        forceCharacterEditorTokenize();
        updateFeatureSupportFlags();
        eventSource.emit(event_types.CHATCOMPLETION_SOURCE_CHANGED, oai_settings.chat_completion_source);
    });

    $('#oai_max_context_unlocked').on('input', function (_e, data) {
        oai_settings.max_context_unlocked = !!$(this).prop('checked');
        if (data?.source !== 'preset') updateModelLimits();
        saveSettingsDebounced();
    });

    $('#openai_show_external_models').on('input', function (_event, data) {
        oai_settings.show_external_models = !!$(this).prop('checked');
        if (data?.source !== 'preset' && oai_settings.chat_completion_source === chat_completion_sources.OPENAI) {
            refreshModelChoices();
        }
        saveSettingsDebounced();
    });

    $('#openai_reverse_proxy, #openai_proxy_access_key').on('input', function (_event, data) {
        updateProxy(
            String($('#openai_reverse_proxy').val()),
            String($('#openai_proxy_access_key').val()),
            data?.source === 'preset',
        );
        saveSettingsDebounced();
    });

    $('#openai_proxy_access_key').on('copy cut', function (event) {
        if ($(this).hasClass('masked-secret')) {
            event.preventDefault();
        }
    });

    $('#claude_assistant_prefill').on('input', function () {
        oai_settings.assistant_prefill = String($(this).val());
        saveSettingsDebounced();
    });

    $('#claude_assistant_impersonation').on('input', function () {
        oai_settings.assistant_impersonation = String($(this).val());
        saveSettingsDebounced();
    });

    $('#openrouter_use_fallback').on('input', function () {
        oai_settings.openrouter_use_fallback = !!$(this).prop('checked');
        saveSettingsDebounced();
    });

    $('#openrouter_allow_fallbacks').on('input', function () {
        oai_settings.openrouter_allow_fallbacks = !!$(this).prop('checked');
        updateOpenRouterProvidersWarning('#openrouter_providers_chat');
        saveSettingsDebounced();
    });

    $('#openrouter_middleout').on('input', function () {
        oai_settings.openrouter_middleout = String($(this).val());
        saveSettingsDebounced();
    });

    $('#squash_system_messages').on('input', function () {
        oai_settings.squash_system_messages = !!$(this).prop('checked');
        saveSettingsDebounced();
    });

    $('#openai_media_inlining').on('input', function () {
        oai_settings.media_inlining = !!$(this).prop('checked');
        updateFeatureSupportFlags();
        saveSettingsDebounced();
    });

    $('#openai_inline_image_quality').on('input', function () {
        oai_settings.inline_image_quality = String($(this).val());
        saveSettingsDebounced();
    });

    $('#continue_prefill').on('input', function () {
        oai_settings.continue_prefill = !!$(this).prop('checked');
        saveSettingsDebounced();
    });

    $('#openai_function_calling').on('input', function () {
        oai_settings.function_calling = !!$(this).prop('checked');
        updateFeatureSupportFlags();
        saveSettingsDebounced();
    });

    $('#tool_call_recurse_limit').on('input', function () {
        oai_settings.tool_call_recurse_limit = Number($(this).val());
        $('#tool_call_recurse_limit_counter').val(oai_settings.tool_call_recurse_limit);
        ToolManager.RECURSE_LIMIT = oai_settings.tool_call_recurse_limit;
        saveSettingsDebounced();
    });

    $('#tool_reasoning_mode').on('input', function () {
        oai_settings.tool_reasoning_mode = getToolReasoningMode({
            ...oai_settings,
            tool_reasoning_mode: String($(this).val()),
        });
        saveSettingsDebounced();
    });

    $('#seed_openai').on('input', function () {
        oai_settings.seed = Number($(this).val());
        saveSettingsDebounced();
    });

    $('#n_openai').on('input', function () {
        oai_settings.n = Number($(this).val());
        saveSettingsDebounced();
    });

    $('#custom_api_url_text').on('input', function () {
        oai_settings.custom_url = String($(this).val());
        saveSettingsDebounced();
    });

    $('#custom_model_id').on('input', function (_event, data) {
        if (data?.source !== 'preset' && oai_settings.chat_completion_source === chat_completion_sources.CUSTOM) {
            applyModel(String($(this).val()));
        }
    });

    $('#custom_prompt_post_processing').on('change', function () {
        oai_settings.custom_prompt_post_processing = String($(this).val());
        updateFeatureSupportFlags();
        saveSettingsDebounced();
    });

    $('#names_behavior').on('input', function () {
        oai_settings.names_behavior = Number($(this).val());
        setNamesBehaviorControls();
        saveSettingsDebounced();
    });

    $('#azure_base_url, #azure_deployment_name').on('input', function (_event, data) {
        const value = String($(this).val());
        if (oai_settings[this.id] === value) return;
        oai_settings[this.id] = value;
        oai_settings.azure_openai_model = '';
        if (data?.source !== 'preset' && oai_settings.chat_completion_source === chat_completion_sources.AZURE_OPENAI) {
            cancelStatusCheck('Azure deployment changed');
            refreshModelChoices(null);
        }
        saveSettingsDebounced();
    });

    $('#azure_api_version').on('input change', function () {
        oai_settings.azure_api_version = String($(this).val());
        saveSettingsDebounced();
    });

    $('#character_names_none').on('input', function () {
        oai_settings.names_behavior = character_names_behavior.NONE;
        setNamesBehaviorControls();
        saveSettingsDebounced();
    });

    $('#character_names_default').on('input', function () {
        oai_settings.names_behavior = character_names_behavior.DEFAULT;
        setNamesBehaviorControls();
        saveSettingsDebounced();
    });

    $('#character_names_completion').on('input', function () {
        oai_settings.names_behavior = character_names_behavior.COMPLETION;
        setNamesBehaviorControls();
        saveSettingsDebounced();
    });

    $('#character_names_content').on('input', function () {
        oai_settings.names_behavior = character_names_behavior.CONTENT;
        setNamesBehaviorControls();
        saveSettingsDebounced();
    });

    $('#continue_postifx').on('input', function () {
        oai_settings.continue_postfix = String($(this).val());
        setContinuePostfixControls();
        saveSettingsDebounced();
    });

    $('#continue_postfix_none').on('input', function () {
        oai_settings.continue_postfix = continue_postfix_types.NONE;
        setContinuePostfixControls();
        saveSettingsDebounced();
    });

    $('#continue_postfix_space').on('input', function () {
        oai_settings.continue_postfix = continue_postfix_types.SPACE;
        setContinuePostfixControls();
        saveSettingsDebounced();
    });

    $('#continue_postfix_newline').on('input', function () {
        oai_settings.continue_postfix = continue_postfix_types.NEWLINE;
        setContinuePostfixControls();
        saveSettingsDebounced();
    });

    $('#continue_postfix_double_newline').on('input', function () {
        oai_settings.continue_postfix = continue_postfix_types.DOUBLE_NEWLINE;
        setContinuePostfixControls();
        saveSettingsDebounced();
    });

    $('#openai_show_thoughts').on('input', function () {
        oai_settings.show_thoughts = !!$(this).prop('checked');
        setToolReasoningControls();
        saveSettingsDebounced();
    });

    $('#openai_reasoning_effort').on('input', function () {
        oai_settings.reasoning_effort = String($(this).val());
        saveSettingsDebounced();
    });

    $('#openai_verbosity').on('input', function () {
        oai_settings.verbosity = String($(this).val());
        saveSettingsDebounced();
    });

    $('#openai_enable_web_search').on('input', function () {
        oai_settings.enable_web_search = !!$(this).prop('checked');
        calculateOpenRouterCost();
        saveSettingsDebounced();
    });

    $('#openai_request_images').on('input', function () {
        oai_settings.request_images = !!$(this).prop('checked');
        saveSettingsDebounced();
    });

    $('#request_image_resolution').on('input', function () {
        oai_settings.request_image_resolution = String($(this).val());
        saveSettingsDebounced();
    });

    $('#request_image_aspect_ratio').on('input', function () {
        oai_settings.request_image_aspect_ratio = String($(this).val());
        saveSettingsDebounced();
    });

    if (!CSS.supports('field-sizing', 'content')) {
        $(document).on('input', '#openai_settings .autoSetHeight', function () {
            resetScrollHeight($(this));
        });
    }

    if (!isMobile()) {
        $('#model_openrouter_select').select2({
            placeholder: t`Select a model`,
            searchInputPlaceholder: t`Search models...`,
            searchInputCssClass: 'text_pole',
            width: '100%',
            templateResult: getOpenRouterModelTemplate,
            matcher: textValueMatcher,
        });
        $('#model_aimlapi_select').select2({
            placeholder: t`Select a model`,
            searchInputPlaceholder: t`Search models...`,
            searchInputCssClass: 'text_pole',
            width: '100%',
            templateResult: getAimlapiModelTemplate,
        });
        $('#model_electronhub_select').select2({
            placeholder: t`Select a model`,
            searchInputPlaceholder: t`Search models...`,
            searchInputCssClass: 'text_pole',
            width: '100%',
            templateResult: getElectronHubModelTemplate,
            matcher: textValueMatcher,
        });
        $('#model_chutes_select').select2({
            placeholder: t`Select a model`,
            searchInputPlaceholder: t`Search models...`,
            searchInputCssClass: 'text_pole',
            width: '100%',
            templateResult: getChutesModelTemplate,
            matcher: textValueMatcher,
        });
        $('#model_nanogpt_select').select2({
            placeholder: t`Select a model`,
            searchInputPlaceholder: t`Search models...`,
            searchInputCssClass: 'text_pole',
            width: '100%',
            templateResult: getNanoGptModelTemplate,
            matcher: textValueMatcher,
        });
        $('#completion_prompt_manager_popup_entry_form_injection_trigger').select2({
            placeholder: t`All types (default)`,
            width: '100%',
            closeOnSelect: false,
        });
    }

    $('#openrouter_providers_chat').on('change', function () {
        const selected = Array.from(/** @type {HTMLSelectElement} */ (this).selectedOptions, (option) => option.value);
        const previous = oai_settings.openrouter_providers;
        oai_settings.openrouter_providers = [
            ...previous.filter((name) => selected.includes(name)),
            ...selected.filter((name) => !previous.includes(name)),
        ];
        refreshOpenRouterProviders();
        saveSettingsDebounced();
    });

    $('#openrouter_quantizations_chat').on('change', function () {
        const selectedQuantizations = $(this).val();

        // Not a multiple select?
        if (!Array.isArray(selectedQuantizations)) {
            return;
        }

        oai_settings.openrouter_quantizations = selectedQuantizations;

        saveSettingsDebounced();
    });

    $('#nanogpt_provider').on('change', function () {
        oai_settings.nanogpt_provider = String($(this).val() || '');
        updateNanoGptProvidersWarning('#nanogpt_provider');
        saveSettingsDebounced();
    });

    $('#nanogpt_payg_override').on('input', function () {
        oai_settings.nanogpt_payg_override = !!$(this).prop('checked');
        saveSettingsDebounced();
    });

    $('#bind_preset_to_connection').on('input', function () {
        oai_settings.bind_preset_to_connection = !!$(this).prop('checked');
        saveSettingsDebounced();
    });

    $('#cc_group_models').on('input', async () => {
        oai_settings.group_models = $('#cc_group_models').prop('checked');
        reconnectOpenAi();
        saveSettingsDebounced();
    });

    $('#cc_sort_models').on('input', async () => {
        oai_settings.sort_models = $('#cc_sort_models').val().toString();
        reconnectOpenAi();
        saveSettingsDebounced();
    });

    $('#api_button_openai').on('click', onConnectButtonClick);
    for (const source of Object.values(chat_completion_sources)) {
        $(modelSelector(source)).on('change', function () {
            const id = String($(this).val() || '');
            if (source === oai_settings.chat_completion_source && id) applyModel(id);
        });
    }
    $('#vertexai_auth_mode').on('change', function () {
        oai_settings.vertexai_auth_mode = String($(this).val());
        toggleVertexAIAuthMode();
        refreshModelChoices();
    });
    $('#vertexai_region').on('input', function () {
        oai_settings.vertexai_region = String($(this).val());
        saveSettingsDebounced();
    });
    $('#vertexai_express_project_id').on('input', function () {
        oai_settings.vertexai_express_project_id = String($(this).val());
        saveSettingsDebounced();
    });
    $('#zai_endpoint').on('input', function () {
        oai_settings.zai_endpoint = String($(this).val());
        saveSettingsDebounced();
    });
    $('#pollinations_endpoint').on('input', function () {
        oai_settings.pollinations_endpoint = String($(this).val());
        $('#pollinations_key_section').toggle(
            oai_settings.pollinations_endpoint === POLLINATIONS_ENDPOINT.AUTHENTICATED,
        );
        reconnectOpenAi();
        saveSettingsDebounced();
    });
    $('#siliconflow_endpoint').on('input', function () {
        oai_settings.siliconflow_endpoint = String($(this).val());
        saveSettingsDebounced();
    });
    $('#minimax_endpoint').on('input', function () {
        oai_settings.minimax_endpoint = String($(this).val());
        saveSettingsDebounced();
    });
    $('#workers_ai_account_id').on('input', function () {
        oai_settings.workers_ai_account_id = String($(this).val());
        saveSettingsDebounced();
    });
    $('#vertexai_service_account_json').on('input', onVertexAIServiceAccountJsonChange);
    $('#vertexai_validate_service_account').on('click', onVertexAIValidateServiceAccount);
    $('#vertexai_clear_service_account').on('click', onVertexAIClearServiceAccount);
    $('#settings_preset_openai').on('change', onSettingsPresetChange);
    $('#new_oai_preset').on('click', onNewPresetClick);
    $('#delete_oai_preset').on('click', onDeletePresetClick);
    $('#openai_preset_import_file').on('input', onPresetImportFileChange);
    $('#export_oai_preset').on('click', onExportPresetClick);
    $('#import_oai_preset').on('click', onImportPresetClick);
    $('#openai_proxy_access_key_show').on('click', onProxyAccessKeyShowClick);
    $('#customize_additional_parameters').on('click', onCustomizeParametersClick);
    $('#openai_proxy_preset').on('change', onProxyPresetChange);
}
