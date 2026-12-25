import { requestModel } from './chat-completion-models.ts';
import { presetFields } from './chat-completion-presets.ts';
import {
    applyAdditionalParameters,
    applyOpenAITokenLimit,
    createGenerationParameters,
    getAdditionalParameters,
} from './generation-parameters.ts';
import { isRetiredChatSource } from './removed-apis.ts';

export type Settings = import('./generation-parameters.ts').ChatCompletionSettings;
import type { GenerationRequest } from './generation-parameters.ts';
export type Profile = Record<string, unknown> & { exclude?: string[] | null };

export function getProfileValues<T extends Profile>(profile: T): T {
    const values = { ...profile };
    for (const command of values.exclude ?? []) delete values[command];
    // Older profiles saved the post-processing command's display value.
    if (values['prompt-post-processing'] === 'none') Object.assign(values, { 'prompt-post-processing': '' });
    return values;
}

function parseProfileJson(value: unknown) {
    if (typeof value !== 'string') return;
    try {
        return JSON.parse(value);
    } catch {
        return undefined;
    }
}

/** A profile can outlive the model behind a deployment. Use the current detection when routing to it. */
function applyAzureDeployment(payload: GenerationRequest, settings: Settings, active: Settings) {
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

/** Preserve the key order of the custom request service. */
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
}: GenerationRequest): GenerationRequest {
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
 */
export async function profileRequest(
    inputs: import('./generation-parameters.ts').GenerationInputs,
    active: Settings,
    {
        profile,
        source,
        proxies,
        preset,
        stream,
        messages,
        maxTokens,
        overrides,
    }: {
        /** Excluded commands already removed. */
        profile: Profile;
        source: string;
        proxies: Array<{ name: string; url: string; password?: string | null }>;
        preset?: Record<string, unknown>;
        stream?: boolean | null;
        messages: GenerationRequest['messages'];
        maxTokens: number;
        overrides?: Record<string, unknown>;
    },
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
        model: requestModel(source, profile.model as string),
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
        for (const field of [
            'custom_url',
            'vertexai_region',
            'zai_endpoint',
            'siliconflow_endpoint',
            'minimax_endpoint',
            'pollinations_endpoint',
        ] as const) {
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

        const fields: Record<string, unknown> = {};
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
