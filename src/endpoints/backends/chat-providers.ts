import fetch from 'node-fetch';
import {
    AIMLAPI_HEADERS,
    AZURE_OPENAI_KEYS,
    MINIMAX_ENDPOINT,
    OPENAI_FIXED_REASONING_EFFORT,
    OPENAI_REASONING_EFFORT_MAP,
    OPENAI_REASONING_EFFORT_MODELS,
} from '../../constants.ts';
import {
    addAssistantPrefix,
    addReasoningContentToToolCalls,
    cachingAtDepthForOpenRouterClaude,
    cachingSystemPromptForOpenRouter,
    convertAI21Messages,
    convertCohereMessages,
    convertMistralMessages,
    convertXAIMessages,
    getPromptNames,
    PROMPT_PROCESSING_TYPE,
    type Message,
} from '../../prompt-converters.ts';
import { type Context, send } from '../../routing.ts';
import { disconnectSignal, tryParse } from '../../util.ts';
import { readSecret, SECRET_KEYS } from '../secrets.ts';
import {
    type ChatRequest,
    type ChatBody,
    cacheTTL,
    enableSystemPromptCache,
    cachingAtDepth,
    streamReply,
    streamUsage,
    sendProviderReply,
    providerFailure,
    processMessages,
    checkPromptRoles,
    promptRoles,
    schemaFormat,
    schemaMessage,
} from './chat-request.ts';
import * as API from './chat-urls.ts';

type Options = {
    tools?: unknown[];
    tool_choice?: ChatBody['tool_choice'];
    top_logprobs?: ChatBody['logprobs'];
    logprobs?: boolean;
    stop?: string[];
    reasoning_effort?: string;
    response_format?: ReturnType<typeof schemaFormat> | { type: 'json_object' };
    stream_options?: ReturnType<typeof streamUsage>;
    web_search?: boolean;
};

function providerOptions(
    body: object,
    apiKey: string | null | undefined,
    signal: AbortSignal,
    headers?: Record<string, string>,
) {
    return {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer ' + apiKey,
            ...headers,
        },
        body: JSON.stringify(body),
        signal,
    };
}

function setTools(options: Options, body: ChatBody) {
    if (body.tools?.length) {
        options.tools = body.tools;
        options.tool_choice = body.tool_choice;
    }
}

function setLogprobs(options: Options, body: ChatBody) {
    if (Number(body.logprobs) > 0) {
        options.top_logprobs = body.logprobs;
        options.logprobs = true;
    }
}

function toolParameters(tool: unknown) {
    if (!tool || typeof tool !== 'object' || !('function' in tool)) return;
    const fn = tool.function;
    if (!fn || typeof fn !== 'object' || !('parameters' in fn)) return;
    const params = fn.parameters;
    if (params && typeof params === 'object') return params;
}

/**
 * Sends a request to AI21 API.
 */
export async function sendAI21Request(request: ChatRequest, c: Context) {
    const apiKey = readSecret(request.user.directories, SECRET_KEYS.AI21, request.body.secret_id);
    if (!apiKey) {
        console.warn('AI21 API key is missing.');
        return send(c, { error: true }, 400);
    }

    const bodyParams: Options = {};
    const signal = disconnectSignal(c.env.outgoing);
    if (request.body.json_schema) {
        bodyParams.response_format = { type: 'json_object' };
        (request.body.messages as unknown[]).push(schemaMessage(request.body.json_schema));
    }
    c.env.outgoing.setHeader('X-Prompt-Transformed', '1');
    const convertedPrompt = convertAI21Messages(
        request.body.messages as Parameters<typeof convertAI21Messages>[0],
        getPromptNames(request.body),
    );
    const body = {
        messages: convertedPrompt,
        model: request.body.model,
        max_tokens: request.body.max_tokens,
        temperature: request.body.temperature,
        top_p: request.body.top_p,
        stop: request.body.stop,
        stream: request.body.stream,
        tools: request.body.tools,
        ...bodyParams,
    };
    const options = {
        method: 'POST',
        headers: {
            accept: 'application/json',
            'content-type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
        signal,
    };

    console.debug('AI21 request:', body);

    try {
        const generateResponse = await fetch(API.AI21 + '/chat/completions', options);
        return await sendProviderReply(c, generateResponse, 'AI21');
    } catch (error) {
        console.error('Error communicating with AI21 API: ', error);
        return providerFailure(c);
    }
}

/**
 * Sends a request to MistralAI API.
 */
export async function sendMistralAIRequest(request: ChatRequest, c: Context) {
    const apiUrl = new URL(request.body.reverse_proxy || API.MISTRAL).toString();
    const apiKey = request.body.reverse_proxy
        ? request.body.proxy_password
        : readSecret(request.user.directories, SECRET_KEYS.MISTRALAI, request.body.secret_id);

    if (!apiKey) {
        console.warn('MistralAI API key is missing.');
        return send(c, { error: true }, 400);
    }

    try {
        const roles = promptRoles(request.body.messages);
        const messages = convertMistralMessages(
            request.body.messages as Parameters<typeof convertMistralMessages>[0],
            getPromptNames(request.body),
        );
        checkPromptRoles(c, roles, messages);
        const signal = disconnectSignal(c.env.outgoing);

        const extra: Options = {};
        setTools(extra, request.body);
        if (request.body.json_schema) extra.response_format = schemaFormat(request.body.json_schema, true);
        const requestBody = {
            model: request.body.model,
            messages,
            temperature: request.body.temperature,
            top_p: request.body.top_p,
            frequency_penalty: request.body.frequency_penalty,
            presence_penalty: request.body.presence_penalty,
            max_tokens: request.body.max_tokens,
            stream: request.body.stream,
            safe_prompt: request.body.safe_prompt,
            random_seed: request.body.seed === -1 ? undefined : request.body.seed,
            stop: Array.isArray(request.body.stop) && request.body.stop.length > 0 ? request.body.stop : undefined,
            ...extra,
        };

        const config = providerOptions(requestBody, apiKey, signal);

        console.debug('MisralAI request:', requestBody);

        const generateResponse = await fetch(apiUrl + '/chat/completions', config);
        return await sendProviderReply(c, generateResponse, 'MistralAI');
    } catch (error) {
        console.error('Error communicating with MistralAI API: ', error);
        return providerFailure(c);
    }
}

/**
 * Sends a request to Cohere API.
 */
export async function sendCohereRequest(request: ChatRequest, c: Context) {
    const apiKey = readSecret(request.user.directories, SECRET_KEYS.COHERE, request.body.secret_id);
    const signal = disconnectSignal(c.env.outgoing);

    if (!apiKey) {
        console.warn('Cohere API key is missing.');
        return send(c, { error: true }, 400);
    }

    try {
        const convertedHistory = convertCohereMessages(
            request.body.messages as Parameters<typeof convertCohereMessages>[0],
            getPromptNames(request.body),
        );
        const tools = request.body.tools ?? [];
        for (const tool of tools) {
            const params = toolParameters(tool);
            if (params && '$schema' in params && params.$schema) delete params.$schema;
        }

        // https://docs.cohere.com/reference/chat
        const requestBody = {
            stream: Boolean(request.body.stream),
            model: request.body.model,
            messages: convertedHistory.chatHistory,
            temperature: request.body.temperature,
            max_tokens: request.body.max_tokens,
            k: request.body.top_k,
            p: request.body.top_p,
            seed: request.body.seed,
            stop_sequences: request.body.stop,
            frequency_penalty: request.body.frequency_penalty,
            presence_penalty: request.body.presence_penalty,
            documents: [],
            tools,
            ...(String(request.body.model).endsWith('08-2024') ? { safety_mode: 'OFF' } : {}),
            ...(request.body.json_schema
                ? { response_format: { type: 'json_schema', schema: request.body.json_schema.value } }
                : {}),
        };

        console.debug('Cohere request:', requestBody);

        const config = providerOptions(requestBody, apiKey, signal);

        const apiUrl = API.COHERE_V2 + '/chat';

        const generateResponse = await fetch(apiUrl, config);
        return await sendProviderReply(c, generateResponse, 'Cohere');
    } catch (error) {
        console.error('Error communicating with Cohere API: ', error);
        return providerFailure(c);
    }
}

/**
 * Sends a request to DeepSeek API.
 */
export async function sendDeepSeekRequest(request: ChatRequest, c: Context) {
    const apiUrl = new URL(request.body.reverse_proxy || API.DEEPSEEK).toString();
    const apiKey = request.body.reverse_proxy
        ? request.body.proxy_password
        : readSecret(request.user.directories, SECRET_KEYS.DEEPSEEK, request.body.secret_id);

    if (!apiKey && !request.body.reverse_proxy) {
        console.warn('DeepSeek API key is missing.');
        return send(c, { error: true }, 400);
    }

    const signal = disconnectSignal(c.env.outgoing);

    try {
        const bodyParams: Options = {};

        setLogprobs(bodyParams, request.body);
        setTools(bodyParams, request.body);
        // DeepSeek doesn't permit empty required arrays.
        for (const tool of bodyParams.tools ?? []) {
            const params = toolParameters(tool);
            if (params && 'required' in params && Array.isArray(params.required) && params.required.length === 0) {
                delete params.required;
            }
        }

        if (request.body.json_schema) {
            bodyParams.response_format = { type: 'json_object' };
            (request.body.messages as unknown[]).push(schemaMessage(request.body.json_schema));
        }

        const processedMessages = addAssistantPrefix(
            processMessages(request, c, PROMPT_PROCESSING_TYPE.SEMI_TOOLS),
            bodyParams.tools,
            'prefix',
        );
        addReasoningContentToToolCalls(processedMessages);

        if (request.body.include_reasoning && request.body.reasoning_effort) {
            bodyParams.reasoning_effort = request.body.reasoning_effort;
        }

        const requestBody = {
            messages: processedMessages,
            model: request.body.model,
            temperature: request.body.temperature,
            max_tokens: request.body.max_tokens,
            stream: request.body.stream,
            presence_penalty: request.body.presence_penalty,
            frequency_penalty: request.body.frequency_penalty,
            top_p: request.body.top_p,
            stop: request.body.stop,
            seed: request.body.seed,
            thinking: { type: request.body.include_reasoning ? 'enabled' : 'disabled' },
            ...bodyParams,
        };

        const config = providerOptions(requestBody, apiKey, signal);

        console.debug('DeepSeek request:', requestBody);

        const generateResponse = await fetch(apiUrl + '/chat/completions', config);

        return await sendProviderReply(c, generateResponse, 'DeepSeek');
    } catch (error) {
        console.error('Error communicating with DeepSeek API: ', error);
        return providerFailure(c);
    }
}

/**
 * Sends a request to XAI API.
 */
export async function sendXaiRequest(request: ChatRequest, c: Context) {
    const apiUrl = new URL(request.body.reverse_proxy || API.XAI).toString();
    const apiKey = request.body.reverse_proxy
        ? request.body.proxy_password
        : readSecret(request.user.directories, SECRET_KEYS.XAI, request.body.secret_id);

    if (!apiKey && !request.body.reverse_proxy) {
        console.warn('xAI API key is missing.');
        return send(c, { error: true }, 400);
    }

    const signal = disconnectSignal(c.env.outgoing);

    try {
        const bodyParams: Options = {};

        setLogprobs(bodyParams, request.body);
        setTools(bodyParams, request.body);

        if (Array.isArray(request.body.stop) && request.body.stop.length > 0) {
            bodyParams.stop = request.body.stop;
        }

        if (request.body.reasoning_effort) {
            bodyParams.reasoning_effort = request.body.reasoning_effort === 'high' ? 'high' : 'low';
        }

        if (request.body.json_schema) {
            bodyParams.response_format = schemaFormat(request.body.json_schema);
        }

        const processedMessages = (request.body.messages = convertXAIMessages(
            request.body.messages as Parameters<typeof convertXAIMessages>[0],
            getPromptNames(request.body),
        ));

        const requestBody = {
            messages: processedMessages,
            model: request.body.model,
            temperature: request.body.temperature,
            max_tokens: request.body.max_tokens,
            max_completion_tokens: request.body.max_completion_tokens,
            stream_options: streamUsage(request),
            stream: request.body.stream,
            presence_penalty: request.body.presence_penalty,
            frequency_penalty: request.body.frequency_penalty,
            top_p: request.body.top_p,
            seed: request.body.seed,
            n: request.body.n,
            ...bodyParams,
        };

        const config = providerOptions(requestBody, apiKey, signal);

        console.debug('xAI request:', requestBody);

        const generateResponse = await fetch(apiUrl + '/chat/completions', config);

        return await sendProviderReply(c, generateResponse, 'xAI');
    } catch (error) {
        console.error('Error communicating with xAI API: ', error);
        return providerFailure(c);
    }
}

/**
 * Sends a request to AI/ML API.
 */
export async function sendAimlapiRequest(request: ChatRequest, c: Context) {
    const apiUrl = API.AIMLAPI;
    const apiKey = readSecret(request.user.directories, SECRET_KEYS.AIMLAPI, request.body.secret_id);

    if (!apiKey) {
        console.warn('AI/ML API key is missing.');
        return send(c, { error: true }, 400);
    }

    const signal = disconnectSignal(c.env.outgoing);

    try {
        const bodyParams: Options = {};

        setLogprobs(bodyParams, request.body);
        setTools(bodyParams, request.body);

        if (Array.isArray(request.body.stop) && request.body.stop.length > 0) {
            bodyParams.stop = request.body.stop;
        }

        if (request.body.reasoning_effort) {
            bodyParams.reasoning_effort = request.body.reasoning_effort;
        }

        if (request.body.json_schema) {
            bodyParams.response_format = schemaFormat(request.body.json_schema, true);
        }

        // AI/ML API publishes per-model schemas, not a common streaming contract.
        if (
            [
                'openai/gpt-oss-120b',
                'deepseek/deepseek-chat',
                'deepseek-chat',
                'deepseek/deepseek-chat-v3-0324',
            ].includes(String(request.body.model))
        ) {
            bodyParams.stream_options = streamUsage(request);
        }

        const requestBody = {
            messages: request.body.messages,
            model: request.body.model,
            temperature: request.body.temperature,
            max_tokens: request.body.max_tokens,
            stream: request.body.stream,
            presence_penalty: request.body.presence_penalty,
            frequency_penalty: request.body.frequency_penalty,
            top_p: request.body.top_p,
            seed: request.body.seed,
            n: request.body.n,
            ...bodyParams,
        };

        const config = providerOptions(requestBody, apiKey, signal, AIMLAPI_HEADERS);

        console.debug('AI/ML API request:', requestBody);

        const generateResponse = await fetch(apiUrl + '/chat/completions', config);

        return await sendProviderReply(c, generateResponse, 'AI/ML API');
    } catch (error) {
        console.error('Error communicating with AI/ML API: ', error);
        return providerFailure(c);
    }
}

/**
 * Sends a request to Electron Hub.
 */
export async function sendElectronHubRequest(request: ChatRequest, c: Context) {
    const apiUrl = API.ELECTRONHUB;
    const apiKey = readSecret(request.user.directories, SECRET_KEYS.ELECTRONHUB, request.body.secret_id);

    if (!apiKey) {
        console.warn('Electron Hub key is missing.');
        return send(c, { error: true }, 400);
    }

    const signal = disconnectSignal(c.env.outgoing);

    try {
        const bodyParams: Options = {};

        if (request.body.enable_web_search) {
            bodyParams.web_search = true;
        }

        setTools(bodyParams, request.body);

        if (request.body.reasoning_effort) {
            bodyParams.reasoning_effort = request.body.reasoning_effort;
        }

        if (request.body.json_schema) {
            bodyParams.response_format = schemaFormat(request.body.json_schema, true);
        }

        const isClaude = /^claude-/.test(String(request.body.model));

        if (Array.isArray(request.body.messages) && isClaude) {
            if (enableSystemPromptCache) {
                cachingSystemPromptForOpenRouter(request.body.messages as Message[], cacheTTL);
            }

            if (cachingAtDepth !== -1) {
                cachingAtDepthForOpenRouterClaude(request.body.messages as Message[], cachingAtDepth, cacheTTL);
            }
        }

        const requestBody = {
            messages: request.body.messages,
            model: request.body.model,
            temperature: request.body.temperature,
            max_tokens: request.body.max_tokens,
            stream: request.body.stream,
            presence_penalty: request.body.presence_penalty,
            frequency_penalty: request.body.frequency_penalty,
            top_p: request.body.top_p,
            top_k: request.body.top_k,
            seed: request.body.seed,
            ...bodyParams,
        };

        const config = providerOptions(requestBody, apiKey, signal);

        console.debug('Electron Hub request:', requestBody);

        const generateResponse = await fetch(apiUrl + '/chat/completions', config);

        return await sendProviderReply(c, generateResponse, 'Electron Hub');
    } catch (error) {
        console.error('Error communicating with Electron Hub: ', error);
        return providerFailure(c);
    }
}

/**
 * Sends a request to Chutes.
 */
export async function sendChutesRequest(request: ChatRequest, c: Context) {
    const apiUrl = API.CHUTES;
    const apiKey = readSecret(request.user.directories, SECRET_KEYS.CHUTES, request.body.secret_id);

    if (!apiKey) {
        console.warn('Chutes key is missing.');
        return send(c, { error: true }, 400);
    }

    const signal = disconnectSignal(c.env.outgoing);

    try {
        const bodyParams: Options = {};

        setTools(bodyParams, request.body);
        setLogprobs(bodyParams, request.body);

        if (request.body.json_schema) {
            bodyParams.response_format = schemaFormat(request.body.json_schema, true);
        }

        const requestBody = {
            messages: request.body.messages,
            model: request.body.model,
            temperature: request.body.temperature,
            max_tokens: request.body.max_tokens,
            stream_options: streamUsage(request),
            stream: request.body.stream,
            presence_penalty: request.body.presence_penalty,
            frequency_penalty: request.body.frequency_penalty,
            repetition_penalty: request.body.repetition_penalty,
            min_p: request.body.min_p,
            top_p: request.body.top_p,
            top_k: request.body.top_k,
            seed: request.body.seed,
            stop: request.body.stop,
            reasoning_effort: request.body.reasoning_effort,
            ...bodyParams,
        };

        const config = providerOptions(requestBody, apiKey, signal);

        console.debug('Chutes request:', requestBody);

        const generateResponse = await fetch(apiUrl + '/chat/completions', config);

        return await sendProviderReply(c, generateResponse, 'Chutes');
    } catch (error) {
        console.error('Error communicating with Chutes: ', error);
        return providerFailure(c);
    }
}

/**
 * Sends a request to MiniMax.
 */
export async function sendMinimaxRequest(request: ChatRequest, c: Context) {
    const apiUrl = request.body.minimax_endpoint === MINIMAX_ENDPOINT.CN ? API.MINIMAX_CN : API.MINIMAX;
    const apiKey = readSecret(request.user.directories, SECRET_KEYS.MINIMAX, request.body.secret_id);

    if (!apiKey) {
        console.warn('MiniMax key is missing.');
        return send(c, { error: true }, 400);
    }

    const signal = disconnectSignal(c.env.outgoing);

    try {
        // MiniMax does not allow consecutive messages with the same role.
        // Merge them into a single message to avoid "invalid chat setting (2013)".
        const messages = processMessages(request, c, PROMPT_PROCESSING_TYPE.MERGE_TOOLS);

        const bodyParams: Options = {};

        setTools(bodyParams, request.body);

        const requestBody = {
            messages: messages,
            model: request.body.model,
            temperature: request.body.temperature,
            max_tokens:
                request.body.model === 'M2-her'
                    ? Math.min(Number(request.body.max_tokens), 2048)
                    : request.body.max_tokens,
            stream_options: streamUsage(request),
            stream: request.body.stream,
            top_p: request.body.top_p,
            stop: request.body.stop,
            ...bodyParams,
        };

        const config = providerOptions(requestBody, apiKey, signal);

        console.debug('MiniMax request:', requestBody);

        const generateResponse = await fetch(apiUrl + '/chat/completions', config);

        return await sendProviderReply(c, generateResponse, 'MiniMax');
    } catch (error) {
        console.error('Error communicating with MiniMax: ', error);
        return providerFailure(c);
    }
}

export async function sendAzureOpenAIRequest(request: ChatRequest, c: Context) {
    // 1. GATHER & VALIDATE SETTINGS
    const { azure_base_url, azure_deployment_name, azure_api_version } = request.body;
    const apiKey = readSecret(request.user.directories, SECRET_KEYS.AZURE_OPENAI, request.body.secret_id);
    if (!azure_base_url || !azure_deployment_name || !azure_api_version || !apiKey) {
        return send(
            c,
            {
                error: {
                    message:
                        'Azure OpenAI configuration is incomplete. Please provide Base URL, Deployment Name, API Version, and API Key in the connection settings.',
                },
            },
            400,
        );
    }

    // 2. PREPARE THE REQUEST
    const url = new URL(`/openai/deployments/${azure_deployment_name}/chat/completions`, azure_base_url);
    url.searchParams.set('api-version', azure_api_version);
    const endpointUrl = url.toString();

    // Create the base payload with all standard parameters
    const apiRequestBody: Record<string, unknown> = {};
    for (const key of AZURE_OPENAI_KEYS) {
        if (Object.hasOwn(request.body, key)) {
            apiRequestBody[key] = request.body[key];
        }
    }

    if (azure_api_version === '2025-04-01-preview') {
        apiRequestBody.stream_options = streamUsage(request);
    }

    // Handle Structured Output (JSON Mode) by translating the custom `json_schema` object.
    if (request.body.json_schema) {
        apiRequestBody.response_format = schemaFormat(request.body.json_schema);
    }

    // Adjust logprobs for Azure OpenAI, which follows the OpenAI Chat Completions API spec.
    if (typeof apiRequestBody.logprobs === 'number' && apiRequestBody.logprobs > 0) {
        apiRequestBody.top_logprobs = apiRequestBody.logprobs;
        apiRequestBody.logprobs = true;
    }

    // Do not send reasoning effort to models which do not support it
    apiRequestBody.reasoning_effort =
        request.body.model !== null && OPENAI_REASONING_EFFORT_MODELS.includes(request.body.model)
            ? (OPENAI_FIXED_REASONING_EFFORT[request.body.model] ??
              OPENAI_REASONING_EFFORT_MAP[String(request.body.reasoning_effort)] ??
              request.body.reasoning_effort)
            : undefined;

    const signal = disconnectSignal(c.env.outgoing);

    const config = {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'api-key': apiKey,
        },
        body: JSON.stringify(apiRequestBody),
        signal,
    };

    console.info(`Sending request to Azure OpenAI: ${endpointUrl}`);
    console.debug('Azure OpenAI Request Body:', apiRequestBody);
    try {
        const fetchResponse = await fetch(endpointUrl, config);

        if (request.body.stream) {
            return await streamReply(c, fetchResponse);
        }

        if (fetchResponse.ok) {
            const json = await fetchResponse.json();
            console.debug('Azure OpenAI response:', json);
            return send(c, json);
        }

        const text = await fetchResponse.text();
        const data = tryParse(text) || {
            error: { message: text || fetchResponse.statusText || 'Unknown error occurred' },
        };
        return send(c, data, 500);
    } catch (error) {
        const message =
            error instanceof Error && error.name === 'AbortError'
                ? 'Request was aborted by the client.'
                : (error instanceof Error && error.message) || 'An unknown network error occurred.';
        return send(c, { error: { message, ...(error && typeof error === 'object' ? error : {}) } }, 500);
    }
}
