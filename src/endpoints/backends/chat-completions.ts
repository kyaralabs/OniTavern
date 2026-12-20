import { createHmac } from 'node:crypto';
import { RESPONSE_ALREADY_SENT } from '@hono/node-server/utils/response';
import fetch, { type RequestInit } from 'node-fetch';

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
    type Message,
    convertTextCompletionPrompt,
    cachingAtDepthForOpenRouterClaude,
    PROMPT_PROCESSING_TYPE,
    addAssistantPrefix,
    embedAudio,
    cachingSystemPromptForOpenRouter,
    addOpenRouterSignatures,
} from '../../prompt-converters.ts';
import { getBody } from '../../request-body.ts';
import { createRouter, getUser, send } from '../../routing.ts';
import { readSecret, SECRET_KEYS } from '../secrets.ts';
import { getCookieSecret } from '../../users.ts';
import { type ModelList, checkStatus, visionModels } from './chat-models.ts';
import * as API from './chat-urls.ts';
import {
    type ChatBody,
    schemaFormat,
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

type ProviderError = string | { message?: string; type?: string };
type ErrorResponse = { error?: ProviderError; detail?: { error?: ProviderError }; message?: string };

type BodyParams = Pick<
    ChatBody,
    | 'logprobs'
    | 'min_p'
    | 'top_a'
    | 'repetition_penalty'
    | 'verbosity'
    | 'reasoning_effort'
    | 'seed'
    | 'tools'
    | 'tool_choice'
> & {
    stream_options?: ReturnType<typeof streamUsage>;
    top_logprobs?: ChatBody['logprobs'];
    user?: string;
    transforms?: string[];
    plugins?: { id: string }[];
    reasoning?: { exclude?: boolean; effort?: string };
    provider?: { allow_fallbacks?: ChatBody['allow_fallbacks']; order?: string[]; quantizations?: string[] };
    route?: 'fallback';
    response_format?: { type: 'json_schema'; json_schema: unknown } | { type: 'json_object' };
    safety_settings?: typeof GEMINI_SAFETY;
    billing_mode?: 'paygo';
    cache_control?: { enabled: boolean; ttl: string };
    thinking?: { type: 'enabled' | 'disabled' };
    stop?: string[];
};

/** Lazily cached instance cookie secret for session affinity. */
let affinityKey: string | undefined;

const openRouterCacheableModels = new Set<string>();

/** Remember models that support prompt cache writing to avoid repeated API calls. */
async function isOpenRouterModelCacheable(modelId: string) {
    if (openRouterCacheableModels.has(modelId)) {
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

        const data = (await response.json()) as ModelList;

        if (!Array.isArray(data?.data)) {
            console.warn('OpenRouter API response format unexpected');
            return false;
        }

        const model = data.data.find((m) => m.id === modelId);
        const supportsCache = model?.pricing?.input_cache_write != null;

        if (supportsCache) {
            openRouterCacheableModels.add(modelId);
        }

        return supportsCache;
    } catch (error) {
        console.warn(
            `Failed to check OpenRouter cache support for ${modelId}:`,
            error instanceof Error ? error.message : error,
        );
        return false;
    }
}

function getOpenRouterTransforms(middleout: ChatBody['middleout']) {
    switch (middleout) {
        case 'on':
            return ['middle-out'];
        case 'off':
            return [];
        case 'auto':
            return undefined;
    }
}

// Chat completions use a boolean logprobs flag and a separate count. Text completions keep the count.
function logprobOptions(logprobs: ChatBody['logprobs'], isTextCompletion: boolean) {
    return !isTextCompletion && Number(logprobs) > 0
        ? { logprobs: true, top_logprobs: logprobs }
        : { logprobs, top_logprobs: undefined };
}

function setSamplingOptions(params: BodyParams, body: ChatBody) {
    if (body.min_p !== undefined) params.min_p = body.min_p;
    if (body.top_a !== undefined) params.top_a = body.top_a;
    if (body.repetition_penalty !== undefined) params.repetition_penalty = body.repetition_penalty;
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
    const body = getBody<'POST /api/backends/chat-completions/generate'>(c);
    const request = { user: getUser(c), body };
    try {
        if (!body) return send(c, { error: true }, 400);

        const source = body.chat_completion_source;
        const postProcessingType = body.custom_prompt_post_processing;
        if (Array.isArray(body.messages) && postProcessingType) {
            console.info('Applying custom prompt post-processing of type', postProcessingType);
            body.messages = processMessages(request, c, postProcessingType);
        }

        if (body.json_schema?.value) {
            body.json_schema.value = flattenSchema(body.json_schema.value, source);
        }

        switch (source) {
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

        const secret = (key: string) => readSecret(request.user.directories, key, body.secret_id);
        const proxyKey = (key: string) => (body.reverse_proxy ? body.proxy_password : secret(key));
        let apiUrl: string | null | undefined;
        let apiKey: string | null | undefined;
        let headers: Record<string, string> = {};
        let bodyParams: BodyParams;
        const isTextCompletion =
            Boolean(body.model && TEXT_COMPLETION_MODELS.includes(body.model)) || typeof body.messages === 'string';

        const streamOptions = isTextCompletion ? undefined : streamUsage(request);

        if (source === CHAT_COMPLETION_SOURCES.OPENAI) {
            apiUrl = new URL(body.reverse_proxy || API.OPENAI).toString();
            apiKey = proxyKey(SECRET_KEYS.OPENAI);
            bodyParams = {
                stream_options: streamOptions,
                ...logprobOptions(body.logprobs, isTextCompletion),
            };

            if (getConfigValue('openai.randomizeUserId', false, 'boolean')) {
                bodyParams.user = uuidv4();
            }

            embedAudio(body.messages as Message[] | string);
        } else if (source === CHAT_COMPLETION_SOURCES.OPENROUTER) {
            apiUrl = API.OPENROUTER;
            apiKey = secret(SECRET_KEYS.OPENROUTER);
            // OpenRouter needs to pass the Referer and X-Title: https://openrouter.ai/docs#requests
            headers = { ...OPENROUTER_HEADERS };
            // OpenRouter always returns usage. Routing metadata distinguishes
            // actual middle-out compression from a configured but unused transform.
            if (!body.enable_web_search) headers['X-OpenRouter-Metadata'] = 'enabled';
            const reasoning = { exclude: !body.include_reasoning, effort: body.reasoning_effort || undefined };
            bodyParams = {
                transforms: getOpenRouterTransforms(body.middleout),
                plugins: body.enable_web_search ? [{ id: 'web' }] : [],
                reasoning,
            };

            if (Number(body.logprobs) > 0) {
                bodyParams.top_logprobs = body.logprobs;
                bodyParams.logprobs = true;
            }

            setSamplingOptions(bodyParams, body);

            if (Array.isArray(body.provider) && body.provider.length > 0) {
                bodyParams.provider = {
                    allow_fallbacks: body.allow_fallbacks ?? true,
                    order: body.provider,
                };
            }

            if (Array.isArray(body.quantizations) && body.quantizations.length > 0) {
                bodyParams.provider ??= {};
                bodyParams.provider.quantizations = body.quantizations;
            }

            if (body.use_fallback) {
                bodyParams.route = 'fallback';
            }

            if (body.verbosity) {
                bodyParams.verbosity = body.verbosity;
            }

            if (body.json_schema) {
                bodyParams.response_format = schemaFormat(body.json_schema);
            }

            const model = String(body.model);
            const isClaude = /^anthropic\/claude/.test(model);
            const isGemini = /google\/gemini/.test(model);
            const isCacheableGemini = isGemini && (await isOpenRouterModelCacheable(model));
            const enableGeminiSystemPromptCache = getConfigValue('gemini.enableSystemPromptCache', false, 'boolean');

            if (Array.isArray(body.messages)) {
                const messages = body.messages as Message[];
                embedAudio(messages);
                addOpenRouterSignatures(messages, model);

                if (isClaude) {
                    if (enableSystemPromptCache) {
                        cachingSystemPromptForOpenRouter(messages, cacheTTL);
                    }

                    if (cachingAtDepth !== -1) {
                        cachingAtDepthForOpenRouterClaude(messages, cachingAtDepth, cacheTTL);
                    }
                }

                if (isCacheableGemini && enableGeminiSystemPromptCache) {
                    cachingSystemPromptForOpenRouter(messages);
                }
            }

            if (isGemini) {
                bodyParams.safety_settings = GEMINI_SAFETY;
            }
        } else if (source === CHAT_COMPLETION_SOURCES.CUSTOM) {
            apiUrl = body.custom_url;
            apiKey = secret(SECRET_KEYS.CUSTOM);
            bodyParams = logprobOptions(body.logprobs, isTextCompletion);

            mergeObjectWithYaml(bodyParams, body.custom_include_body ?? '');
            mergeObjectWithYaml(headers, body.custom_include_headers ?? '');
            embedAudio(body.messages as Message[] | string);
            if (body.json_schema) {
                bodyParams.response_format = schemaFormat(body.json_schema);
            }
        } else if (source === CHAT_COMPLETION_SOURCES.PERPLEXITY) {
            apiUrl = API.PERPLEXITY;
            apiKey = secret(SECRET_KEYS.PERPLEXITY);
            bodyParams = {
                reasoning_effort: body.reasoning_effort,
            };
            body.messages = processMessages(request, c, PROMPT_PROCESSING_TYPE.STRICT);
            if (body.json_schema) {
                bodyParams.response_format = {
                    type: 'json_schema',
                    json_schema: {
                        schema: body.json_schema.value,
                    },
                };
            }
        } else if (source === CHAT_COMPLETION_SOURCES.GROQ) {
            apiUrl = API.GROQ;
            apiKey = secret(SECRET_KEYS.GROQ);
            bodyParams = { stream_options: streamOptions };
            if (body.json_schema) {
                bodyParams.response_format = schemaFormat(body.json_schema, true);
            }
        } else if (source === CHAT_COMPLETION_SOURCES.FIREWORKS) {
            apiUrl = API.FIREWORKS;
            apiKey = secret(SECRET_KEYS.FIREWORKS);
            bodyParams = { stream_options: streamOptions };
            if (body.reasoning_effort) {
                bodyParams.reasoning_effort = body.reasoning_effort;
            }
            if (body.json_schema) {
                bodyParams.response_format = schemaFormat(body.json_schema, true);
            }
            const chatId = String(body.chat_id ?? '');
            if (chatId) {
                affinityKey ??= getCookieSecret(globalThis.DATA_ROOT);
                headers['x-session-affinity'] = createHmac('sha256', affinityKey)
                    .update(chatId)
                    .digest('hex')
                    .slice(0, 16);
            }
        } else if (source === CHAT_COMPLETION_SOURCES.NANOGPT) {
            apiUrl = API.NANOGPT;
            apiKey = secret(SECRET_KEYS.NANOGPT);
            bodyParams = { stream_options: streamOptions };
            if (body.nanogpt_provider) {
                headers['X-Provider'] = body.nanogpt_provider;
            }
            if (body.nanogpt_payg_override) {
                headers['X-Billing-Mode'] = 'paygo';
                bodyParams.billing_mode = 'paygo';
            }
            if (body.enable_web_search && !/:online$/.test(String(body.model))) {
                body.model = `${body.model}:online`;
            }
            setSamplingOptions(bodyParams, body);
            if (body.reasoning_effort) {
                const effort = NANOGPT_REASONING_EFFORT_MAP[body.reasoning_effort];
                bodyParams.reasoning = { effort };
            }

            const isClaude = /(?:^|\/)claude[-_]/.test(String(body.model));
            if (enableSystemPromptCache && isClaude) {
                bodyParams.cache_control = {
                    enabled: true,
                    ttl: cacheTTL,
                };
            }
        } else if (source === CHAT_COMPLETION_SOURCES.POLLINATIONS) {
            const isAnonymous = body.pollinations_endpoint === POLLINATIONS_ENDPOINT.ANONYMOUS;
            apiUrl = isAnonymous ? API.POLLINATIONS_ANON : API.POLLINATIONS;
            apiKey = isAnonymous ? 'anonymous' : secret(SECRET_KEYS.POLLINATIONS);
            bodyParams = {
                seed: body.seed ?? Math.floor(Math.random() * 99999999),
                stream_options: isAnonymous ? undefined : streamOptions,
            };
            if (!isAnonymous) {
                bodyParams.reasoning_effort = body.reasoning_effort;
                if (body.json_schema) {
                    bodyParams.response_format = {
                        type: 'json_schema',
                        json_schema: {
                            schema: body.json_schema.value,
                        },
                    };
                }
            }
        } else if (source === CHAT_COMPLETION_SOURCES.MOONSHOT) {
            apiUrl = new URL(body.reverse_proxy || API.MOONSHOT).toString();
            apiKey = proxyKey(SECRET_KEYS.MOONSHOT);
            bodyParams = {
                stream_options: streamOptions,
                thinking: {
                    type: body.include_reasoning ? 'enabled' : 'disabled',
                },
            };
            body.json_schema
                ? setJsonObjectFormat(bodyParams, body.messages as unknown[], body.json_schema)
                : addAssistantPrefix(body.messages as Message[], [], 'partial');
        } else if (source === CHAT_COMPLETION_SOURCES.COMETAPI) {
            throw new Error('This provider is temporarily disabled.');
        } else if (source === CHAT_COMPLETION_SOURCES.ZAI) {
            const defaultApiUrl = body.zai_endpoint === ZAI_ENDPOINT.CODING ? API.ZAI_CODING : API.ZAI_COMMON;
            apiUrl = new URL(body.reverse_proxy || defaultApiUrl).toString();
            apiKey = proxyKey(SECRET_KEYS.ZAI);
            headers = {
                'Accept-Language': 'en-US,en',
            };
            bodyParams = {
                thinking: {
                    type: body.include_reasoning ? 'enabled' : 'disabled',
                },
            };
            if (body.json_schema) {
                setJsonObjectFormat(bodyParams, body.messages as unknown[], body.json_schema);
            }
        } else if (source === CHAT_COMPLETION_SOURCES.SILICONFLOW) {
            apiUrl = body.siliconflow_endpoint === SILICONFLOW_ENDPOINT.CN ? API.SILICONFLOW_CN : API.SILICONFLOW;
            apiKey = secret(SECRET_KEYS.SILICONFLOW);
            bodyParams = {};
            if (body.json_schema) {
                setJsonObjectFormat(bodyParams, body.messages as unknown[], body.json_schema);
            }
        } else if (source === CHAT_COMPLETION_SOURCES.WORKERS_AI) {
            apiKey = secret(SECRET_KEYS.WORKERS_AI);
            const accountId = String(body.workers_ai_account_id || '').trim();
            if (!accountId) {
                console.warn('Cloudflare Workers AI Account ID is missing.');
                return send(c, { error: true }, 400);
            }
            apiUrl = `${API.WORKERS_AI}/${encodeURIComponent(accountId)}/ai/v1`;
            bodyParams = {
                repetition_penalty: body.repetition_penalty,
            };
            if (body.json_schema) {
                bodyParams.response_format = {
                    type: 'json_schema',
                    json_schema: body.json_schema.value,
                };
            }
        } else {
            console.warn('This chat completion source is not supported yet.');
            return send(c, { error: true }, 400);
        }

        // Only some OpenAI models support reasoning effort.
        if (
            body.reasoning_effort &&
            [CHAT_COMPLETION_SOURCES.CUSTOM, CHAT_COMPLETION_SOURCES.OPENAI].includes(source)
        ) {
            if (body.model && OPENAI_REASONING_EFFORT_MODELS.includes(body.model)) {
                bodyParams.reasoning_effort =
                    OPENAI_FIXED_REASONING_EFFORT[body.model] ??
                    OPENAI_REASONING_EFFORT_MAP[body.reasoning_effort] ??
                    body.reasoning_effort;
            }
            if (source === CHAT_COMPLETION_SOURCES.CUSTOM && /^koboldcpp\/(.+)$/.test(String(body.model))) {
                bodyParams.reasoning_effort = body.reasoning_effort;
            }
        }

        if (body.verbosity && [CHAT_COMPLETION_SOURCES.CUSTOM, CHAT_COMPLETION_SOURCES.OPENAI].includes(source)) {
            if (OPENAI_VERBOSITY_MODELS.test(String(body.model))) {
                bodyParams.verbosity = body.verbosity;
            }
        }

        if (!apiKey && !body.reverse_proxy && source !== CHAT_COMPLETION_SOURCES.CUSTOM) {
            console.warn('OpenAI API key is missing.');
            return send(c, { error: true }, 400);
        }

        // Add custom stop sequences
        if (Array.isArray(body.stop) && body.stop.length > 0) {
            bodyParams.stop = body.stop;
        }

        if (isTextCompletion) c.env.outgoing.setHeader('X-Prompt-Transformed', '1');
        const textPrompt = isTextCompletion ? convertTextCompletionPrompt(body.messages as Message[] | string) : '';
        const endpointUrl =
            isTextCompletion && source !== CHAT_COMPLETION_SOURCES.OPENROUTER
                ? `${apiUrl}/completions`
                : `${apiUrl}/chat/completions`;

        const signal = disconnectSignal(c.env.outgoing);

        if (!isTextCompletion && Array.isArray(body.tools) && body.tools.length > 0) {
            bodyParams.tools = body.tools;
            bodyParams.tool_choice = body.tool_choice;
        }

        if (body.json_schema && !bodyParams.response_format) {
            bodyParams.response_format = schemaFormat(body.json_schema);
        }

        const requestBody = {
            messages: isTextCompletion ? undefined : body.messages,
            prompt: isTextCompletion ? textPrompt : undefined,
            model: body.model,
            temperature: body.temperature,
            max_tokens: body.max_tokens,
            max_completion_tokens: body.max_completion_tokens,
            stream: body.stream,
            presence_penalty: body.presence_penalty,
            frequency_penalty: body.frequency_penalty,
            top_p: body.top_p,
            top_k: body.top_k,
            stop: isTextCompletion ? undefined : body.stop,
            seed: body.seed,
            n: body.n,
            ...bodyParams,
        };

        if (source === CHAT_COMPLETION_SOURCES.CUSTOM) {
            excludeKeysByYaml(requestBody, body.custom_exclude_body ?? '');
        }

        const config: RequestInit = {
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

        if (body.stream) {
            console.info('Streaming request in progress');
            return await streamReply(c, fetchResponse);
        }

        if (fetchResponse.ok) {
            const json = await fetchResponse.json();
            console.debug('Chat Completion response:', json);
            return send(c, json);
        } else {
            const responseText = await fetchResponse.text();
            const errorData = tryParse<ErrorResponse>(responseText);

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
        if (!c.env.outgoing.headersSent) {
            const message =
                error instanceof Error && 'code' in error && error.code === 'ECONNREFUSED'
                    ? `Connection refused: ${error.message}`
                    : (error instanceof Error && error.message) || 'Unknown error occurred';
            return send(c, { error: { message, ...(typeof error === 'object' && error) } }, 502);
        }
        c.env.outgoing.end();
        return RESPONSE_ALREADY_SENT;
    }
});

router.route('/multimodal-models', visionModels);
