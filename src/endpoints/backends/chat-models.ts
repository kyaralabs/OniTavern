import fetch from 'node-fetch';
import urlJoin from 'url-join';

import {
    AIMLAPI_HEADERS,
    CHAT_COMPLETION_SOURCES,
    OPENROUTER_HEADERS,
    POLLINATIONS_ENDPOINT,
    SILICONFLOW_ENDPOINT,
} from '../../constants.ts';
import { getBody } from '../../request-body.ts';
import { type Context, createRouter, getUser, send, sendJson, sendStatus } from '../../routing.js';
import { color, getConfigValue, mergeObjectWithYaml, trimTrailingSlash } from '../../util.ts';
import { readSecret, SECRET_KEYS } from '../secrets.ts';
import { fetchGoogleModels, GoogleModelsHttpError } from './google-models.ts';
import * as API from './chat-urls.ts';

type FireworksModel = {
    name: string;
    displayName: string;
    contextLength: number;
    kind: string;
    supportsTools: boolean;
    supportsImageInput: boolean;
};

type NamedModel = { name: string; id?: string };
type ChatModel = {
    id: string;
    context_length?: number;
    pricing?: { prompt?: number | string; completion?: number | string; input_cache_write?: number | string | null };
};
export type ModelList = { data?: ChatModel[]; models?: NamedModel[] };

function workersModelsUrl(id: string | number | null | undefined) {
    const accountId = String(id || '').trim();
    if (!accountId) return '';
    const url = new URL(`${API.WORKERS_AI}/${encodeURIComponent(accountId)}/ai/models/search`);
    url.searchParams.set('task', 'Text Generation');
    url.searchParams.set('per_page', '1000');
    return url.href;
}

export async function checkStatus(c: Context) {
    const body = getBody<'POST /api/backends/chat-completions/status'>(c);
    const { directories } = getUser(c);
    const source = body.chat_completion_source;
    const secret = (key: string) => readSecret(directories, key, body.secret_id);
    const proxyKey = (key: string) => (body.reverse_proxy ? body.proxy_password : secret(key));
    try {
        let apiUrl: string;
        let apiKey: string | null | undefined;
        let headers: Record<string, string> = {};
        let queryParams: Record<string, string> = {};

        if (source === CHAT_COMPLETION_SOURCES.OPENAI) {
            apiUrl = new URL(body.reverse_proxy || API.OPENAI).toString();
            apiKey = proxyKey(SECRET_KEYS.OPENAI);
        } else if (source === CHAT_COMPLETION_SOURCES.OPENROUTER) {
            apiUrl = API.OPENROUTER;
            apiKey = secret(SECRET_KEYS.OPENROUTER);
            // OpenRouter needs to pass the Referer and X-Title: https://openrouter.ai/docs#requests
            headers = { ...OPENROUTER_HEADERS };
        } else if (source === CHAT_COMPLETION_SOURCES.MISTRALAI) {
            apiUrl = new URL(body.reverse_proxy || API.MISTRAL).toString();
            apiKey = proxyKey(SECRET_KEYS.MISTRALAI);
        } else if (source === CHAT_COMPLETION_SOURCES.CUSTOM) {
            apiUrl = body.custom_url ?? '';
            apiKey = secret(SECRET_KEYS.CUSTOM);
            if (body.custom_include_headers) mergeObjectWithYaml(headers, body.custom_include_headers);
        } else if (source === CHAT_COMPLETION_SOURCES.COHERE) {
            apiUrl = API.COHERE_V1;
            apiKey = secret(SECRET_KEYS.COHERE);
        } else if (source === CHAT_COMPLETION_SOURCES.CHUTES) {
            apiUrl = API.CHUTES;
            apiKey = secret(SECRET_KEYS.CHUTES);
        } else if (source === CHAT_COMPLETION_SOURCES.ELECTRONHUB) {
            apiUrl = API.ELECTRONHUB;
            apiKey = secret(SECRET_KEYS.ELECTRONHUB);
        } else if (source === CHAT_COMPLETION_SOURCES.NANOGPT) {
            apiUrl = API.NANOGPT;
            apiKey = secret(SECRET_KEYS.NANOGPT);
            queryParams = { detailed: 'true' };
        } else if (source === CHAT_COMPLETION_SOURCES.DEEPSEEK) {
            apiUrl = new URL(body.reverse_proxy || API.DEEPSEEK.replace('/beta', '')).toString();
            apiKey = proxyKey(SECRET_KEYS.DEEPSEEK);
        } else if (source === CHAT_COMPLETION_SOURCES.XAI) {
            apiUrl = new URL(body.reverse_proxy || API.XAI).toString();
            apiKey = proxyKey(SECRET_KEYS.XAI);
        } else if (source === CHAT_COMPLETION_SOURCES.AIMLAPI) {
            apiUrl = API.AIMLAPI;
            apiKey = secret(SECRET_KEYS.AIMLAPI);
            headers = { ...AIMLAPI_HEADERS };
        } else if (source === CHAT_COMPLETION_SOURCES.POLLINATIONS) {
            const isAnonymous = body.pollinations_endpoint === POLLINATIONS_ENDPOINT.ANONYMOUS;
            apiUrl = 'https://gen.pollinations.ai/text';
            apiKey = isAnonymous ? 'anonymous' : secret(SECRET_KEYS.POLLINATIONS);
        } else if (source === CHAT_COMPLETION_SOURCES.GROQ) {
            apiUrl = API.GROQ;
            apiKey = secret(SECRET_KEYS.GROQ);
        } else if (source === CHAT_COMPLETION_SOURCES.COMETAPI) {
            apiUrl = API.COMETAPI;
            apiKey = secret(SECRET_KEYS.COMETAPI);
            throw new Error('This provider is temporarily disabled.');
        } else if (source === CHAT_COMPLETION_SOURCES.MOONSHOT) {
            apiUrl = new URL(body.reverse_proxy || API.MOONSHOT).toString();
            apiKey = proxyKey(SECRET_KEYS.MOONSHOT);
        } else if (source === CHAT_COMPLETION_SOURCES.FIREWORKS) {
            apiKey = secret(SECRET_KEYS.FIREWORKS);
            const modelsUrl =
                'https://api.fireworks.ai/v1/accounts/fireworks/models?filter=supports_serverless%3Dtrue&pageSize=200';

            try {
                const response = await fetch(modelsUrl, {
                    method: 'GET',
                    headers: {
                        Authorization: 'Bearer ' + apiKey,
                        ...headers,
                    },
                });

                if (response.ok) {
                    const data = (await response.json()) as { models?: FireworksModel[] };
                    const models = Array.isArray(data?.models)
                        ? data.models
                              .filter((m) => m?.contextLength > 0 && m?.kind !== 'EMBEDDING_MODEL')
                              .map((m) => ({
                                  id: m.name,
                                  name: m.displayName,
                                  context_length: m.contextLength,
                                  supports_tools: m.supportsTools,
                                  supports_image_input: m.supportsImageInput,
                              }))
                        : [];

                    // Add fast router versions for models that have them
                    const fastRouters = {
                        'accounts/fireworks/models/glm-5p2': 'accounts/fireworks/routers/glm-5p2-fast',
                        'accounts/fireworks/models/kimi-k2p6': 'accounts/fireworks/routers/kimi-k2p6-fast',
                        'accounts/fireworks/models/kimi-k2p7-code': 'accounts/fireworks/routers/kimi-k2p7-code-fast',
                        'accounts/fireworks/models/kimi-k3': 'accounts/fireworks/routers/kimi-k3-fast',
                    };
                    for (const [standardId, fastId] of Object.entries(fastRouters)) {
                        const standard = models.find((m) => m.id === standardId);
                        if (standard) {
                            models.push({
                                ...standard,
                                id: fastId,
                                name: standard.name + ' (fast)',
                            });
                        }
                    }

                    console.debug(
                        'Available Fireworks models:',
                        models.map((m) => m.id),
                    );
                    return send(c, { data: models });
                } else {
                    console.warn('Fireworks models endpoint failed:', response.status, response.statusText);
                    return send(c, { error: true, data: { data: [] } });
                }
            } catch (error) {
                console.error('Error fetching Fireworks models:', error);
                return send(c, { error: true, data: { data: [] } });
            }
        } else if (source === CHAT_COMPLETION_SOURCES.MAKERSUITE) {
            apiKey = proxyKey(SECRET_KEYS.MAKERSUITE);
            apiUrl = trimTrailingSlash(body.reverse_proxy || API.MAKERSUITE);
            const apiVersion = getConfigValue('gemini.apiVersion', 'v1beta');
            const modelsUrl =
                !apiKey && body.reverse_proxy
                    ? `${apiUrl}/${apiVersion}/models`
                    : `${apiUrl}/${apiVersion}/models?key=${apiKey}`;

            if (!apiKey && !body.reverse_proxy) {
                console.warn('Google AI Studio API key is missing.');
                return send(c, { error: true }, 400);
            }

            try {
                const models = await fetchGoogleModels(modelsUrl);
                console.info(
                    'Available Google AI Studio models:',
                    models.map((m) => m.id),
                );
                return send(c, { data: models });
            } catch (error) {
                if (error instanceof GoogleModelsHttpError) {
                    console.warn('Google AI Studio models endpoint failed:', error.status, error.statusText);
                    return send(c, { error: true, bypass: true, data: { data: [] } });
                }

                console.error('Error fetching Google AI Studio models:', error);
                return send(c, { error: true, bypass: true, data: { data: [] } });
            }
        } else if (source === CHAT_COMPLETION_SOURCES.AZURE_OPENAI) {
            const { azure_base_url, azure_deployment_name, azure_api_version } = body;
            const apiKey = secret(SECRET_KEYS.AZURE_OPENAI);

            // 1) Validate configuration from the frontend
            if (!apiKey || !azure_base_url || !azure_deployment_name || !azure_api_version) {
                console.warn('Azure OpenAI status check failed: missing config from frontend.');
                return send(c, { error: true, message: 'Azure configuration is incomplete.' }, 400);
            }
            // 2) Build URLs using the URL API for consistency and robustness.
            const modelsUrl = new URL('/openai/models', azure_base_url);
            modelsUrl.searchParams.set('api-version', azure_api_version);

            const chatUrl = new URL(`/openai/deployments/${azure_deployment_name}/chat/completions`, azure_base_url);
            chatUrl.searchParams.set('api-version', azure_api_version);

            // Map common status codes to user-friendly error messages
            const azureStatusErrorMap: Record<number, string> = {
                400: 'API version may be invalid for this resource.',
                401: 'Invalid API key or insufficient permissions.',
                403: 'Invalid API key or insufficient permissions.',
                404: 'Endpoint URL appears incorrect (404).',
            };

            try {
                // ---- A) GET /models: fast sanity check for endpoint + api key + api version ----
                const apiConfigTest = await fetch(modelsUrl, {
                    method: 'GET',
                    headers: { 'api-key': apiKey, Accept: 'application/json' },
                });

                if (!apiConfigTest.ok) {
                    let errText = '';
                    try {
                        errText = await apiConfigTest.text();
                    } catch {
                        /* response body may be empty */
                    }

                    console.warn(
                        'Azure OpenAI GET /models failed:',
                        apiConfigTest.status,
                        apiConfigTest.statusText,
                        errText || '',
                    );

                    const defaultMessage = `Azure Models endpoint error: ${apiConfigTest.statusText}`;
                    const message = azureStatusErrorMap[apiConfigTest.status] ?? defaultMessage;
                    return send(c, { error: true, message }, apiConfigTest.status);
                }

                // ---- B) POST /chat/completions: verify deployment + read underlying model ID ----
                // Small, deterministic probe to minimize cost/latency
                const modelPayload = {
                    messages: [{ role: 'user', content: 'Say word Hi' }],
                    stream: false,
                    max_completion_tokens: 5,
                };

                const modelRequest = await fetch(chatUrl, {
                    method: 'POST',
                    headers: { 'api-key': apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
                    body: JSON.stringify(modelPayload),
                });

                let modelResponse: unknown;
                try {
                    modelResponse = await modelRequest.json();
                } catch {
                    modelResponse = { raw: 'Failed to parse JSON response from chat completions probe.' };
                }

                const modelId =
                    modelResponse && typeof modelResponse === 'object' && 'model' in modelResponse
                        ? modelResponse.model
                        : undefined;
                if (!modelId) {
                    console.warn('Azure status check succeeded but could not find a model ID in the response.');
                    console.debug('Azure Response Body:', modelResponse);
                    // Keep a benign success to avoid UX disruption in the UI
                    return send(c, { data: [] });
                }

                console.info(color.green('Azure OpenAI connection successful. Detected model:'), modelId);
                // Consistent response format: always an array of { id }
                return send(c, { data: [{ id: modelId }] });
            } catch (error) {
                console.error('Azure OpenAI status check connection error:', error);
                return send(c, { error: true, message: 'Failed to connect to the Azure endpoint.' }, 500);
            }
        } else if (source === CHAT_COMPLETION_SOURCES.SILICONFLOW) {
            apiUrl = body.siliconflow_endpoint === SILICONFLOW_ENDPOINT.CN ? API.SILICONFLOW_CN : API.SILICONFLOW;
            apiKey = secret(SECRET_KEYS.SILICONFLOW);
            queryParams = { type: 'text', sub_type: 'chat' };
        } else if (source === CHAT_COMPLETION_SOURCES.WORKERS_AI) {
            apiKey = secret(SECRET_KEYS.WORKERS_AI);

            if (!apiKey) {
                console.warn('Cloudflare Workers AI API key is missing.');
                return send(c, { error: true }, 400);
            }

            try {
                const modelsUrl = workersModelsUrl(body.workers_ai_account_id);
                if (!modelsUrl) {
                    console.warn('Cloudflare Workers AI Account ID is missing.');
                    return send(c, { error: true }, 400);
                }

                const response = await fetch(modelsUrl, {
                    method: 'GET',
                    headers: {
                        Authorization: 'Bearer ' + apiKey,
                    },
                });

                if (response.ok) {
                    const data = (await response.json()) as { result?: NamedModel[] };
                    const models = Array.isArray(data?.result)
                        ? data.result.map((model) => ({ ...model, id: model.name }))
                        : [];

                    console.debug(
                        'Available Cloudflare Workers AI models:',
                        models.map((m) => m.id),
                    );
                    return send(c, { data: models });
                } else {
                    console.warn('Cloudflare Workers AI models endpoint failed:', response.status, response.statusText);
                    return send(c, { error: true }, response.status);
                }
            } catch (error) {
                console.error('Error fetching Cloudflare Workers AI models:', error);
                return send(c, { error: true }, 500);
            }
        } else {
            console.warn('This chat completion source is not supported yet.');
            return send(c, { error: true }, 400);
        }

        if (!apiKey && !body.reverse_proxy && source !== CHAT_COMPLETION_SOURCES.CUSTOM) {
            console.warn('Chat Completion API key is missing.');
            return send(c, { error: true }, 400);
        }

        const modelsUrl = new URL(urlJoin(apiUrl, '/models'));
        for (const [key, value] of Object.entries(queryParams)) modelsUrl.searchParams.append(key, value);
        const response = await fetch(modelsUrl, {
            method: 'GET',
            headers: {
                Authorization: 'Bearer ' + apiKey,
                ...headers,
            },
        });

        if (response.ok) {
            let data = (await response.json()) as ModelList | NamedModel[];

            if (source === CHAT_COMPLETION_SOURCES.POLLINATIONS && Array.isArray(data)) {
                data = { data: data.map((model) => ({ id: model.name, ...model })) };
            }

            if (source === CHAT_COMPLETION_SOURCES.CHUTES && !Array.isArray(data) && Array.isArray(data?.data)) {
                data.data = data.data
                    .filter((model) => model?.id)
                    .map((model) => {
                        if (model.pricing?.prompt !== undefined && model.pricing?.completion !== undefined) {
                            return {
                                ...model,
                                pricing: {
                                    ...model.pricing,
                                    input: model.pricing.prompt,
                                    output: model.pricing.completion,
                                },
                            };
                        }
                        return model;
                    });
            }

            // Express sent the result before logging. Even malformed model metadata must leave it intact.
            const reply = send(c, data);
            logModels(source, Array.isArray(data) ? {} : data);
            return reply;
        } else {
            console.error(
                'Chat Completion status check failed. Either Access Token is incorrect or API endpoint is down.',
            );
            return send(c, { error: true, data: { data: [] } });
        }
    } catch (e) {
        console.error(e);
        return send(c, { error: true });
    }
}

function logModels(source: string, data: ModelList) {
    try {
        if (source === CHAT_COMPLETION_SOURCES.OPENROUTER && Array.isArray(data?.data)) {
            const models: { tokens_per_dollar: string; context_length?: number }[] = [];

            data.data.forEach((model) => {
                const tokens_dollar = 1 / (1000 * Number(model.pricing?.prompt));
                const tokens_rounded = (Math.round(tokens_dollar * 1000) / 1000).toFixed(0);
                Object.assign(models, {
                    [model.id]: {
                        tokens_per_dollar: tokens_rounded + 'k',
                        context_length: model.context_length,
                    },
                });
            });

            console.info('Available OpenRouter models:', models);
        } else if (source === CHAT_COMPLETION_SOURCES.MISTRALAI) {
            console.info(data?.data);
        } else {
            const models =
                source === CHAT_COMPLETION_SOURCES.COHERE && Array.isArray(data?.models)
                    ? data.models.map((model) => ({ id: model.name, ...model }))
                    : data?.data;

            if (Array.isArray(models)) {
                const modelIds = models
                    .filter((x) => x && typeof x === 'object')
                    .map((x) => x.id)
                    .sort();
                console.info('Available models:', modelIds);
            } else {
                console.warn('Chat Completion endpoint did not return a list of models.');
            }
        }
    } catch (error) {
        console.error(error);
    }
}

type VisionModel = {
    id: string;
    input_modalities?: string[];
    features?: string[];
    capabilities?: { vision?: boolean };
    metadata?: { vision?: boolean };
    supports_image_in?: boolean;
};
type WorkersModel = { name: string; properties?: { property_id: string; value: string }[] };

/**
 * Return an empty list for missing credentials or a refusal. A broken response is a 500
 * unless the provider's list is optional.
 */
async function listVisionModels<T = { data: VisionModel[] }>(
    c: Context,
    url: string | (() => string),
    select: (data: T) => string[],
    secret?: string,
) {
    try {
        const key = secret && readSecret(getUser(c).directories, secret);
        const target = typeof url === 'function' ? url() : url;
        if ((secret && !key) || !target) {
            return sendJson(c, []);
        }
        const response = await fetch(target, key ? { headers: { Authorization: 'Bearer ' + key } } : undefined);
        if (!response.ok) {
            return sendJson(c, []);
        }
        return sendJson(c, select((await response.json()) as T));
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
}

export const visionModels = createRouter();

visionModels.post('/pollinations', (c) =>
    listVisionModels<{ name: string; input_modalities?: string[] }[]>(c, 'https://gen.pollinations.ai/models', (data) =>
        Array.isArray(data)
            ? data
                  .filter((m) => Array.isArray(m?.input_modalities) && m.input_modalities.includes('image'))
                  .map((m) => m.name)
            : [],
    ),
);

visionModels.post('/aimlapi', (c) =>
    listVisionModels(c, API.AIMLAPI + '/models', (data) =>
        Array.isArray(data?.data)
            ? data.data.filter((m) => m?.features?.includes('openai/chat-completion.vision')).map((m) => m.id)
            : [],
    ),
);

visionModels.post('/nanogpt', (c) =>
    listVisionModels(c, API.NANOGPT + '/models?detailed=true', (data) =>
        Array.isArray(data?.data) ? data.data.filter((m) => m?.capabilities?.vision).map((m) => m.id) : [],
    ),
);

visionModels.post('/electronhub', (c) =>
    listVisionModels(c, API.ELECTRONHUB + '/models', (data) =>
        data.data.filter((m) => m.metadata?.vision).map((m) => m.id),
    ),
);

visionModels.post('/chutes', (c) =>
    listVisionModels(
        c,
        API.CHUTES + '/models',
        (data) => data.data.filter((m) => m.input_modalities?.includes('image')).map((m) => m.id),
        SECRET_KEYS.CHUTES,
    ),
);

visionModels.post('/mistral', (c) =>
    listVisionModels(
        c,
        API.MISTRAL + '/models',
        (data) => data.data.filter((m) => m.capabilities?.vision).map((m) => m.id),
        SECRET_KEYS.MISTRALAI,
    ),
);

visionModels.post('/xai', (c) =>
    // Only the language models endpoint lists input modalities.
    listVisionModels<{ models: VisionModel[] }>(
        c,
        API.XAI + '/language-models',
        (data) => {
            const models = data.models.filter((m) => m.input_modalities?.includes('image')).map((m) => m.id);
            // The endpoint says this model doesn't support images, but it does.
            if (!models.includes('grok-4-0709')) {
                models.push('grok-4-0709');
            }
            return models;
        },
        SECRET_KEYS.XAI,
    ),
);

visionModels.post('/moonshot', (c) =>
    listVisionModels(
        c,
        API.MOONSHOT + '/models',
        (data) => data.data.filter((m) => m.supports_image_in).map((m) => m.id),
        SECRET_KEYS.MOONSHOT,
    ),
);

visionModels.post('/workers_ai', (c) =>
    listVisionModels<{ result?: WorkersModel[] }>(
        c,
        () => {
            const body = getBody<'POST /api/backends/chat-completions/multimodal-models/workers_ai'>(c);
            return workersModelsUrl(body.workers_ai_account_id);
        },
        (data) =>
            Array.isArray(data?.result)
                ? data.result
                      .filter(
                          (m) =>
                              Array.isArray(m.properties) &&
                              m.properties.some((p) => p.property_id === 'vision' && p.value === 'true'),
                      )
                      .map((m) => m.name)
                : [],
        SECRET_KEYS.WORKERS_AI,
    ),
);
