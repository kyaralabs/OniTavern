import { requestModel } from './chat-completion-models.js';
import { presetFields } from './chat-completion-presets.js';
import {
    applyAdditionalParameters,
    applyOpenAITokenLimit,
    createGenerationParameters,
    getAdditionalParameters,
} from './generation-parameters.js';
import { isRetiredChatSource } from './removed-apis.js';

/**
 * @typedef {import('./generation-parameters.js').ChatCompletionSettings} Settings
 * @typedef {import('./generation-parameters.js').GenerationRequest} GenerationRequest
 * @typedef {Record<string, unknown> & { exclude?: string[] | null }} Profile
 */

/**
 * @template {Profile} T
 * @param {T} profile
 * @returns {T}
 */
export function getProfileValues(profile) {
    const values = { ...profile };
    for (const command of values.exclude ?? []) delete values[command];
    // Older profiles saved the post-processing command's display value.
    if (values['prompt-post-processing'] === 'none') Object.assign(values, { 'prompt-post-processing': '' });
    return values;
}

/** @param {unknown} value */
function parseProfileJson(value) {
    if (typeof value !== 'string') return;
    try {
        return JSON.parse(value);
    } catch {
        return undefined;
    }
}

/**
 * A profile can outlive the model behind a deployment. Use the current detection when routing to it.
 * @param {GenerationRequest} payload
 * @param {Settings} settings
 * @param {Settings} active
 */
function applyAzureDeployment(payload, settings, active) {
    if (payload.chat_completion_source !== 'azure_openai') return;
    payload.azure_base_url ??= settings.azure_base_url;
    payload.azure_deployment_name ??= settings.azure_deployment_name;
    payload.azure_api_version ??= settings.azure_api_version;
    if (
        payload.azure_base_url === active.azure_base_url &&
        payload.azure_deployment_name === active.azure_deployment_name
    ) {
        payload.model = active.azure_openai_model;
    }
}

/** Preserve the key order of the custom request service.
 * @param {GenerationRequest} request
 * @returns {GenerationRequest}
 */
function requestData({
    stream = false,
    messages,
    model,
    chat_completion_source,
    max_tokens,
    temperature,
    custom_url,
    reverse_proxy,
    proxy_password,
    custom_prompt_post_processing,
    ...props
}) {
    const payload = {
        stream,
        messages,
        model,
        chat_completion_source,
        max_tokens,
        temperature,
        custom_url,
        reverse_proxy,
        proxy_password,
        custom_prompt_post_processing,
        use_sysprompt: true,
        ...props,
    };
    for (const [key, value] of Object.entries(payload)) {
        if (value === undefined) Reflect.deleteProperty(payload, key);
    }
    return payload;
}

/**
 * Build a request without switching the active connection. Only a saved preset
 * supplies generation settings. Missing overrides inherit its values.
 * @param {import('./generation-parameters.js').GenerationInputs} inputs
 * @param {Settings} active
 * @param {object} options
 * @param {Profile} options.profile Excluded commands already removed.
 * @param {string} options.source
 * @param {Array<{name: string, url: string, password?: string | null}>} options.proxies
 * @param {Record<string, unknown>} [options.preset]
 * @param {boolean | null} [options.stream]
 * @param {GenerationRequest['messages']} options.messages
 * @param {number} options.maxTokens
 * @param {Record<string, unknown>} [options.overrides]
 */
export async function profileRequest(
    inputs,
    active,
    { profile, source, proxies, preset, stream, messages, maxTokens, overrides },
) {
    const proxy = proxies.find((entry) => entry.name === profile.proxy);
    const providers = source === 'openrouter' ? parseProfileJson(profile['openrouter-providers']) : undefined;
    const saved = profile['additional-parameters'];
    const parameters = saved === '' ? {} : parseProfileJson(saved);
    const additionalParameters =
        parameters && typeof parameters === 'object' && !Array.isArray(parameters) ? parameters : undefined;
    const url = typeof profile['api-url'] === 'string' ? profile['api-url'] : undefined;
    const request = requestData({
        stream,
        messages,
        max_tokens: maxTokens,
        model: requestModel(source, /** @type {string} */ (profile.model)),
        chat_completion_source: source,
        secret_id: typeof profile['secret-id'] === 'string' ? profile['secret-id'] : undefined,
        custom_url: url,
        vertexai_region: url,
        zai_endpoint: url,
        siliconflow_endpoint: url,
        minimax_endpoint: url,
        pollinations_endpoint: url,
        reverse_proxy: proxy?.url,
        proxy_password: proxy?.password,
        custom_prompt_post_processing:
            typeof profile['prompt-post-processing'] === 'string' ? profile['prompt-post-processing'] : undefined,
        provider: Array.isArray(providers) ? providers : undefined,
        ...overrides,
    });

    let payload;
    if (preset) {
        const settings = structuredClone(active);
        const retired = isRetiredChatSource(preset.chat_completion_source);
        for (const [key, value] of Object.entries(preset)) {
            const field = presetFields[key];
            if (field && !(retired && field[1])) Object.assign(settings, { [field[0]]: value });
        }
        settings.chat_completion_source = request.chat_completion_source ?? settings.chat_completion_source;
        settings.custom_prompt_post_processing =
            request.custom_prompt_post_processing ?? settings.custom_prompt_post_processing;
        applyAzureDeployment(request, settings, active);
        // Prefer a URL from the profile, then the preset, then current settings.
        for (const field of /** @type {const} */ ([
            'custom_url',
            'vertexai_region',
            'zai_endpoint',
            'siliconflow_endpoint',
            'minimax_endpoint',
            'pollinations_endpoint',
        ])) {
            request[field] = request[field] || settings[field] || active[field];
        }
        const data = await createGenerationParameters(inputs, settings, request.model, 'quiet', request.messages, {
            additionalParameters,
        });
        payload = requestData({ ...data.generate_data, ...request });
        applyOpenAITokenLimit(payload, settings, request.max_completion_tokens ?? request.max_tokens);
    } else {
        const source = request.chat_completion_source;
        if (source === 'openrouter') request.provider ??= active.openrouter_providers;
        /** @type {Record<string, unknown>} */
        const fields = {};
        applyAdditionalParameters(
            fields,
            source,
            additionalParameters ?? getAdditionalParameters(active, source),
            inputs.substituteParams,
        );
        payload = { ...fields, ...request };
        applyOpenAITokenLimit(payload, active);
    }
    applyAzureDeployment(payload, active, active);
    return payload;
}
