/* eslint-disable dot-notation */
import { createHmac } from 'node:crypto';
import { RESPONSE_ALREADY_SENT } from '@hono/node-server/utils/response';
import fetch from 'node-fetch';

import {
    CHAT_COMPLETION_SOURCES,
    GEMINI_SAFETY,
    NANOGPT_REASONING_EFFORT_MAP,
    OPENAI_FIXED_REASONING_EFFORT,
    OPENAI_REASONING_EFFORT_MAP,
    OPENAI_REASONING_EFFORT_MODELS,
    OPENAI_VERBOSITY_MODELS,
    OPENROUTER_HEADERS,
    SILICONFLOW_ENDPOINT,
    ZAI_ENDPOINT,
    POLLINATIONS_ENDPOINT,
} from '../../constants.ts';
import {
    disconnectSignal,
    getConfigValue,
    tryParse,
    uuidv4,
    mergeObjectWithYaml,
    excludeKeysByYaml,
    flattenSchema,
} from '../../util.ts';
import {
    convertTextCompletionPrompt,
    cachingAtDepthForOpenRouterClaude,
    PROMPT_PROCESSING_TYPE,
    addAssistantPrefix,
    embedAudio,
    cachingSystemPromptForOpenRouter,
    addOpenRouterSignatures,
} from '../../prompt-converters.ts';
import { createRouter, getBody, getUser, send } from '../../routing.js';
import { readSecret, SECRET_KEYS } from '../secrets.ts';
import { getCookieSecret } from '../../users.ts';
import { checkStatus, visionModels } from './chat-models.ts';
import * as API from './chat-urls.ts';
import {
    cacheTTL,
    enableSystemPromptCache,
    cachingAtDepth,
    streamReply,
    streamUsage,
    processMessages,
    setJsonObjectFormat,
} from './chat-request.ts';
import {
    sendAI21Request,
    sendMistralAIRequest,
    sendCohereRequest,
    sendDeepSeekRequest,
    sendXaiRequest,
    sendAimlapiRequest,
    sendElectronHubRequest,
    sendChutesRequest,
    sendMinimaxRequest,
    sendAzureOpenAIRequest,
} from './chat-providers.ts';
import { sendClaudeRequest } from './chat-claude.ts';
import { sendMakerSuiteRequest } from './chat-google.ts';

/**
 * Lazily-cached HMAC key (instance cookie secret) for session-affinity hashing.
 * @type {string|undefined}
 */
let affinityKey;
function getAffinityKey() {
    if (affinityKey === undefined) {
        affinityKey = getCookieSecret(globalThis.DATA_ROOT);
    }
    return affinityKey;
}

/**
 * Cache for cacheable (writing) OpenRouter model IDs.
 * @type {string[]}
 */
const openRouterCacheableModels = [];

/**
 * Checks if an OpenRouter model supports prompt cache writing.
 * Uses a cache to avoid repeated API calls.
 * @param {string} modelId - The OpenRouter model ID
 * @returns {Promise<boolean>} `true` if the model supports writing cache
 */
async function isOpenRouterModelCacheable(modelId) {
    if (openRouterCacheableModels.includes(modelId)) {
        return true;
    }

    try {
        const response = await fetch(`${API.OPENROUTER}/models`, {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: AbortSignal.timeout(5000),
        });

        if (!response.ok) {
            console.warn(`OpenRouter models API returned ${response.status}: ${response.statusText}`);
            return false;
        }

        /** @type {any} */
        const data = await response.json();

        if (!Array.isArray(data?.data)) {
            console.warn('OpenRouter API response format unexpected');
            return false;
        }

        const model = data.data.find((m) => m.id === modelId);
        const supportsCache = model?.pricing?.input_cache_write != null;

        if (supportsCache) {
            openRouterCacheableModels.push(modelId);
        }

        return supportsCache;
    } catch (error) {
        console.warn(`Failed to check OpenRouter cache support for ${modelId}:`, error.message);
        return false;
    }
}

/**
 * @typedef {import('../../routing.js').Context} Context
 * @typedef {ReturnType<typeof chatRequest>} ChatRequest
 */

/** @param {Context} c */
function chatRequest(c) {
    return { user: getUser(c), body: getBody(c) };
}

/**
 * Gets OpenRouter transforms based on the request.
 * @param {ChatRequest} request
 * @returns {string[] | undefined} OpenRouter transforms
 */
function getOpenRouterTransforms(request) {
    switch (request.body.middleout) {
        case 'on':
            return ['middle-out'];
        case 'off':
            return [];
        case 'auto':
            return undefined;
    }
}

/**
 * Gets OpenRouter plugins based on the request.
 * @param {ChatRequest} request
 * @returns {any[]} OpenRouter plugins
 */
function getOpenRouterPlugins(request) {
    const plugins = [];

    if (request.body.enable_web_search) {
        plugins.push({ id: 'web' });
    }

    return plugins;
}
const TEXT_COMPLETION_MODELS = [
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

export const router = createRouter(['/multimodal-models']);

router.post('/status', checkStatus);

router.post('/generate', async (c) => {
    const request = chatRequest(c);
    try {
        if (!request.body) return send(c, { error: true }, 400);

        const postProcessingType = request.body.custom_prompt_post_processing;
        if (Array.isArray(request.body.messages) && postProcessingType) {
            console.info('Applying custom prompt post-processing of type', postProcessingType);
            request.body.messages = processMessages(request, c, postProcessingType);
        }

        if (request.body.json_schema?.value) {
            request.body.json_schema.value = flattenSchema(
                request.body.json_schema.value,
                request.body.chat_completion_source,
            );
        }

        switch (request.body.chat_completion_source) {
            case CHAT_COMPLETION_SOURCES.CLAUDE:
                return await sendClaudeRequest(request, c);
            case CHAT_COMPLETION_SOURCES.AI21:
                return await sendAI21Request(request, c);
            case CHAT_COMPLETION_SOURCES.MAKERSUITE:
            case CHAT_COMPLETION_SOURCES.VERTEXAI:
                return await sendMakerSuiteRequest(request, c);
            case CHAT_COMPLETION_SOURCES.MISTRALAI:
                return await sendMistralAIRequest(request, c);
            case CHAT_COMPLETION_SOURCES.COHERE:
                return await sendCohereRequest(request, c);
            case CHAT_COMPLETION_SOURCES.DEEPSEEK:
                return await sendDeepSeekRequest(request, c);
            case CHAT_COMPLETION_SOURCES.AIMLAPI:
                return await sendAimlapiRequest(request, c);
            case CHAT_COMPLETION_SOURCES.XAI:
                return await sendXaiRequest(request, c);
            case CHAT_COMPLETION_SOURCES.CHUTES:
                return await sendChutesRequest(request, c);
            case CHAT_COMPLETION_SOURCES.MINIMAX:
                return await sendMinimaxRequest(request, c);
            case CHAT_COMPLETION_SOURCES.ELECTRONHUB:
                return await sendElectronHubRequest(request, c);
            case CHAT_COMPLETION_SOURCES.AZURE_OPENAI:
                return await sendAzureOpenAIRequest(request, c);
        }

        let apiUrl;
        let apiKey;
        let headers;
        let bodyParams;
        const isTextCompletion =
            Boolean(request.body.model && TEXT_COMPLETION_MODELS.includes(request.body.model)) ||
            typeof request.body.messages === 'string';

        const streamOptions = isTextCompletion ? undefined : streamUsage(request);

        if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.OPENAI) {
            apiUrl = new URL(request.body.reverse_proxy || API.OPENAI).toString();
            apiKey = request.body.reverse_proxy
                ? request.body.proxy_password
                : readSecret(request.user.directories, SECRET_KEYS.OPENAI, request.body.secret_id);
            headers = {};
            bodyParams = {
                stream_options: streamOptions,
                logprobs: request.body.logprobs,
                top_logprobs: undefined,
            };

            // Adjust logprobs params for Chat Completions API, which expects { top_logprobs: number; logprobs: boolean; }
            if (!isTextCompletion && bodyParams.logprobs > 0) {
                bodyParams.top_logprobs = bodyParams.logprobs;
                bodyParams.logprobs = true;
            }

            if (getConfigValue('openai.randomizeUserId', false, 'boolean')) {
                bodyParams['user'] = uuidv4();
            }

            embedAudio(request.body.messages);
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.OPENROUTER) {
            apiUrl = API.OPENROUTER;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.OPENROUTER, request.body.secret_id);
            // OpenRouter needs to pass the Referer and X-Title: https://openrouter.ai/docs#requests
            headers = { ...OPENROUTER_HEADERS };
            // OpenRouter always returns usage. Routing metadata distinguishes
            // actual middle-out compression from a configured but unused transform.
            if (!request.body.enable_web_search) headers['X-OpenRouter-Metadata'] = 'enabled';
            const includeReasoning = Boolean(request.body.include_reasoning);
            bodyParams = {
                transforms: getOpenRouterTransforms(request),
                plugins: getOpenRouterPlugins(request),
                reasoning: {
                    exclude: !includeReasoning,
                },
            };

            if (request.body.logprobs > 0) {
                bodyParams['top_logprobs'] = request.body.logprobs;
                bodyParams['logprobs'] = true;
            }

            if (request.body.min_p !== undefined) {
                bodyParams['min_p'] = request.body.min_p;
            }

            if (request.body.top_a !== undefined) {
                bodyParams['top_a'] = request.body.top_a;
            }

            if (request.body.repetition_penalty !== undefined) {
                bodyParams['repetition_penalty'] = request.body.repetition_penalty;
            }

            if (Array.isArray(request.body.provider) && request.body.provider.length > 0) {
                bodyParams['provider'] = {
                    allow_fallbacks: request.body.allow_fallbacks ?? true,
                    order: request.body.provider ?? [],
                };
            }

            if (Array.isArray(request.body.quantizations) && request.body.quantizations.length > 0) {
                bodyParams['provider'] ??= {};
                bodyParams['provider']['quantizations'] = request.body.quantizations;
            }

            if (request.body.use_fallback) {
                bodyParams['route'] = 'fallback';
            }

            if (request.body.reasoning_effort) {
                bodyParams['reasoning']['effort'] = request.body.reasoning_effort;
            }

            if (request.body.verbosity) {
                bodyParams['verbosity'] = request.body.verbosity;
            }

            if (request.body.json_schema) {
                bodyParams['response_format'] = {
                    type: 'json_schema',
                    json_schema: {
                        name: request.body.json_schema.name,
                        strict: request.body.json_schema.strict ?? true,
                        schema: request.body.json_schema.value,
                    },
                };
            }

            const isClaude = /^anthropic\/claude/.test(request.body.model);
            const isGemini = /google\/gemini/.test(request.body.model);
            const isCacheableGemini = isGemini && (await isOpenRouterModelCacheable(request.body.model));
            const enableGeminiSystemPromptCache = getConfigValue('gemini.enableSystemPromptCache', false, 'boolean');

            if (Array.isArray(request.body.messages)) {
                embedAudio(request.body.messages);
                addOpenRouterSignatures(request.body.messages, request.body.model);

                if (isClaude) {
                    if (enableSystemPromptCache) {
                        cachingSystemPromptForOpenRouter(request.body.messages, cacheTTL);
                    }

                    if (cachingAtDepth !== -1) {
                        cachingAtDepthForOpenRouterClaude(request.body.messages, cachingAtDepth, cacheTTL);
                    }
                }

                if (isCacheableGemini && enableGeminiSystemPromptCache) {
                    cachingSystemPromptForOpenRouter(request.body.messages);
                }
            }

            if (isGemini) {
                bodyParams['safety_settings'] = GEMINI_SAFETY;
            }
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.CUSTOM) {
            apiUrl = request.body.custom_url;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.CUSTOM, request.body.secret_id);
            headers = {};
            bodyParams = {
                logprobs: request.body.logprobs,
                top_logprobs: undefined,
            };

            // Adjust logprobs params for Chat Completions API, which expects { top_logprobs: number; logprobs: boolean; }
            if (!isTextCompletion && bodyParams.logprobs > 0) {
                bodyParams.top_logprobs = bodyParams.logprobs;
                bodyParams.logprobs = true;
            }

            mergeObjectWithYaml(bodyParams, request.body.custom_include_body);
            mergeObjectWithYaml(headers, request.body.custom_include_headers);
            embedAudio(request.body.messages);
            if (request.body.json_schema) {
                bodyParams['response_format'] = {
                    type: 'json_schema',
                    json_schema: {
                        name: request.body.json_schema.name,
                        strict: request.body.json_schema.strict ?? true,
                        schema: request.body.json_schema.value,
                    },
                };
            }
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.PERPLEXITY) {
            apiUrl = API.PERPLEXITY;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.PERPLEXITY, request.body.secret_id);
            headers = {};
            bodyParams = {
                reasoning_effort: request.body.reasoning_effort,
            };
            request.body.messages = processMessages(request, c, PROMPT_PROCESSING_TYPE.STRICT);
            if (request.body.json_schema) {
                bodyParams['response_format'] = {
                    type: 'json_schema',
                    json_schema: {
                        schema: request.body.json_schema.value,
                    },
                };
            }
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.GROQ) {
            apiUrl = API.GROQ;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.GROQ, request.body.secret_id);
            headers = {};
            bodyParams = { stream_options: streamOptions };
            if (request.body.json_schema) {
                bodyParams['response_format'] = {
                    type: 'json_schema',
                    json_schema: {
                        name: request.body.json_schema.name,
                        description: request.body.json_schema.description,
                        schema: request.body.json_schema.value,
                        strict: request.body.json_schema.strict ?? true,
                    },
                };
            }
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.FIREWORKS) {
            apiUrl = API.FIREWORKS;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.FIREWORKS, request.body.secret_id);
            headers = {};
            bodyParams = { stream_options: streamOptions };
            if (request.body.reasoning_effort) {
                bodyParams['reasoning_effort'] = request.body.reasoning_effort;
            }
            if (request.body.json_schema) {
                bodyParams['response_format'] = {
                    type: 'json_schema',
                    json_schema: {
                        name: request.body.json_schema.name,
                        description: request.body.json_schema.description,
                        schema: request.body.json_schema.value,
                        strict: request.body.json_schema.strict ?? true,
                    },
                };
            }
            const chatId = String(request.body.chat_id ?? '');
            if (chatId) {
                headers['x-session-affinity'] = createHmac('sha256', getAffinityKey())
                    .update(chatId)
                    .digest('hex')
                    .slice(0, 16);
            }
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.NANOGPT) {
            apiUrl = API.NANOGPT;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.NANOGPT, request.body.secret_id);
            headers = {};
            bodyParams = { stream_options: streamOptions };
            if (request.body.nanogpt_provider) {
                headers['X-Provider'] = request.body.nanogpt_provider;
            }
            if (request.body.nanogpt_payg_override) {
                headers['X-Billing-Mode'] = 'paygo';
                bodyParams['billing_mode'] = 'paygo';
            }
            if (request.body.enable_web_search && !/:online$/.test(request.body.model)) {
                request.body.model = `${request.body.model}:online`;
            }
            if (request.body.min_p !== undefined) {
                bodyParams['min_p'] = request.body.min_p;
            }
            if (request.body.top_a !== undefined) {
                bodyParams['top_a'] = request.body.top_a;
            }
            if (request.body.repetition_penalty !== undefined) {
                bodyParams['repetition_penalty'] = request.body.repetition_penalty;
            }
            if (request.body.reasoning_effort) {
                const effort = NANOGPT_REASONING_EFFORT_MAP[request.body.reasoning_effort];
                bodyParams['reasoning'] = { effort: effort };
            }

            const isClaude = /(?:^|\/)claude[-_]/.test(request.body.model);
            if (enableSystemPromptCache && isClaude) {
                bodyParams['cache_control'] = {
                    enabled: true,
                    ttl: cacheTTL,
                };
            }
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.POLLINATIONS) {
            const isAnonymous = request.body.pollinations_endpoint === POLLINATIONS_ENDPOINT.ANONYMOUS;
            apiUrl = isAnonymous ? API.POLLINATIONS_ANON : API.POLLINATIONS;
            apiKey = isAnonymous
                ? 'anonymous'
                : readSecret(request.user.directories, SECRET_KEYS.POLLINATIONS, request.body.secret_id);
            headers = {};
            bodyParams = {
                seed: request.body.seed ?? Math.floor(Math.random() * 99999999),
                stream_options: isAnonymous ? undefined : streamOptions,
            };
            if (!isAnonymous) {
                bodyParams['reasoning_effort'] = request.body.reasoning_effort;
                if (request.body.json_schema) {
                    bodyParams['response_format'] = {
                        type: 'json_schema',
                        json_schema: {
                            schema: request.body.json_schema.value,
                        },
                    };
                }
            }
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.MOONSHOT) {
            apiUrl = new URL(request.body.reverse_proxy || API.MOONSHOT).toString();
            apiKey = request.body.reverse_proxy
                ? request.body.proxy_password
                : readSecret(request.user.directories, SECRET_KEYS.MOONSHOT, request.body.secret_id);
            headers = {};
            bodyParams = {
                stream_options: streamOptions,
                thinking: {
                    type: request.body.include_reasoning ? 'enabled' : 'disabled',
                },
            };
            request.body.json_schema
                ? setJsonObjectFormat(bodyParams, request.body.messages, request.body.json_schema)
                : addAssistantPrefix(request.body.messages, [], 'partial');
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.COMETAPI) {
            apiUrl = API.COMETAPI;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.COMETAPI, request.body.secret_id);
            headers = {};
            bodyParams = {
                reasoning_effort: request.body.reasoning_effort,
            };
            throw new Error('This provider is temporarily disabled.');
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.ZAI) {
            const defaultApiUrl = request.body.zai_endpoint === ZAI_ENDPOINT.CODING ? API.ZAI_CODING : API.ZAI_COMMON;
            apiUrl = new URL(request.body.reverse_proxy || defaultApiUrl).toString();
            apiKey = request.body.reverse_proxy
                ? request.body.proxy_password
                : readSecret(request.user.directories, SECRET_KEYS.ZAI, request.body.secret_id);
            headers = {
                'Accept-Language': 'en-US,en',
            };
            bodyParams = {
                thinking: {
                    type: request.body.include_reasoning ? 'enabled' : 'disabled',
                },
            };
            if (request.body.json_schema) {
                setJsonObjectFormat(bodyParams, request.body.messages, request.body.json_schema);
            }
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.SILICONFLOW) {
            const defaultApiUrl =
                request.body.siliconflow_endpoint === SILICONFLOW_ENDPOINT.CN ? API.SILICONFLOW_CN : API.SILICONFLOW;
            apiUrl = defaultApiUrl;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.SILICONFLOW, request.body.secret_id);
            headers = {};
            bodyParams = {};
            if (request.body.json_schema) {
                setJsonObjectFormat(bodyParams, request.body.messages, request.body.json_schema);
            }
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.WORKERS_AI) {
            apiKey = readSecret(request.user.directories, SECRET_KEYS.WORKERS_AI, request.body.secret_id);
            const accountId = String(request.body.workers_ai_account_id || '').trim();
            if (!accountId) {
                console.warn('Cloudflare Workers AI Account ID is missing.');
                return send(c, { error: true }, 400);
            }
            apiUrl = `${API.WORKERS_AI}/${encodeURIComponent(accountId)}/ai/v1`;
            headers = {};
            bodyParams = {
                repetition_penalty: request.body.repetition_penalty,
            };
            if (request.body.json_schema) {
                bodyParams['response_format'] = {
                    type: 'json_schema',
                    json_schema: request.body.json_schema.value,
                };
            }
        } else {
            console.warn('This chat completion source is not supported yet.');
            return send(c, { error: true }, 400);
        }

        // A few of OpenAIs reasoning models support reasoning effort
        if (
            request.body.reasoning_effort &&
            [CHAT_COMPLETION_SOURCES.CUSTOM, CHAT_COMPLETION_SOURCES.OPENAI].includes(
                request.body.chat_completion_source,
            )
        ) {
            if (OPENAI_REASONING_EFFORT_MODELS.includes(request.body.model)) {
                bodyParams['reasoning_effort'] =
                    OPENAI_FIXED_REASONING_EFFORT[request.body.model] ??
                    OPENAI_REASONING_EFFORT_MAP[request.body.reasoning_effort] ??
                    request.body.reasoning_effort;
            }
            if (
                request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.CUSTOM &&
                /^koboldcpp\/(.+)$/.test(request.body.model)
            ) {
                bodyParams['reasoning_effort'] = request.body.reasoning_effort;
            }
        }

        if (
            request.body.verbosity &&
            [CHAT_COMPLETION_SOURCES.CUSTOM, CHAT_COMPLETION_SOURCES.OPENAI].includes(
                request.body.chat_completion_source,
            )
        ) {
            if (OPENAI_VERBOSITY_MODELS.test(request.body.model)) {
                bodyParams['verbosity'] = request.body.verbosity;
            }
        }

        if (
            !apiKey &&
            !request.body.reverse_proxy &&
            request.body.chat_completion_source !== CHAT_COMPLETION_SOURCES.CUSTOM
        ) {
            console.warn('OpenAI API key is missing.');
            return send(c, { error: true }, 400);
        }

        // Add custom stop sequences
        if (Array.isArray(request.body.stop) && request.body.stop.length > 0) {
            bodyParams['stop'] = request.body.stop;
        }

        if (isTextCompletion) c.env.outgoing.setHeader('X-Prompt-Transformed', '1');
        const textPrompt = isTextCompletion ? convertTextCompletionPrompt(request.body.messages) : '';
        const endpointUrl =
            isTextCompletion && request.body.chat_completion_source !== CHAT_COMPLETION_SOURCES.OPENROUTER
                ? `${apiUrl}/completions`
                : `${apiUrl}/chat/completions`;

        const signal = disconnectSignal(c.env.outgoing);

        if (!isTextCompletion && Array.isArray(request.body.tools) && request.body.tools.length > 0) {
            bodyParams['tools'] = request.body.tools;
            bodyParams['tool_choice'] = request.body.tool_choice;
        }

        if (request.body.json_schema && !bodyParams['response_format']) {
            bodyParams['response_format'] = {
                type: 'json_schema',
                json_schema: {
                    name: request.body.json_schema.name,
                    strict: request.body.json_schema.strict ?? true,
                    schema: request.body.json_schema.value,
                },
            };
        }

        const requestBody = {
            messages: isTextCompletion === false ? request.body.messages : undefined,
            prompt: isTextCompletion === true ? textPrompt : undefined,
            model: request.body.model,
            temperature: request.body.temperature,
            max_tokens: request.body.max_tokens,
            max_completion_tokens: request.body.max_completion_tokens,
            stream: request.body.stream,
            presence_penalty: request.body.presence_penalty,
            frequency_penalty: request.body.frequency_penalty,
            top_p: request.body.top_p,
            top_k: request.body.top_k,
            stop: isTextCompletion === false ? request.body.stop : undefined,
            seed: request.body.seed,
            n: request.body.n,
            ...bodyParams,
        };

        if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.CUSTOM) {
            excludeKeysByYaml(requestBody, request.body.custom_exclude_body);
        }

        /** @type {import('node-fetch').RequestInit} */
        const config = {
            method: 'post',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer ' + apiKey,
                ...headers,
            },
            body: JSON.stringify(requestBody),
            signal,
        };

        console.debug('Chat Completion request:', requestBody);

        const fetchResponse = await fetch(endpointUrl, config);

        if (request.body.stream) {
            console.info('Streaming request in progress');
            return await streamReply(c, fetchResponse);
        }

        if (fetchResponse.ok) {
            /** @type {any} */
            const json = await fetchResponse.json();
            console.debug('Chat Completion response:', json);
            return send(c, json);
        } else {
            const responseText = await fetchResponse.text();
            /** @typedef {string | { message?: string, type?: string }} ProviderError */
            /** @type {{ error?: ProviderError, detail?: {error?: ProviderError}, message?: string } | undefined} */
            const errorData = tryParse(responseText);

            // Tell the user what the provider said, as a streamed request does, rather than only the HTTP status.
            const providerError = errorData?.error ?? errorData?.detail?.error;
            const message =
                (typeof providerError === 'string' ? providerError : providerError?.message) ||
                errorData?.message ||
                (!errorData && responseText) ||
                fetchResponse.statusText ||
                'Unknown error occurred';
            const quota_error =
                fetchResponse.status === 429 &&
                typeof errorData?.error === 'object' &&
                errorData.error?.type === 'insufficient_quota';
            console.error('Chat completion request error: ', message, responseText);

            return send(c, { error: { message }, quota_error });
        }
    } catch (error) {
        console.error('Generation failed', error);
        const message =
            error.code === 'ECONNREFUSED'
                ? `Connection refused: ${error.message}`
                : error.message || 'Unknown error occurred';

        if (!c.env.outgoing.headersSent) {
            return send(c, { error: { message, ...error } }, 502);
        }
        c.env.outgoing.end();
        return RESPONSE_ALREADY_SENT;
    }
});

router.route('/multimodal-models', visionModels);
