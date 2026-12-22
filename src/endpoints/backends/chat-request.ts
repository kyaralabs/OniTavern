import { RESPONSE_ALREADY_SENT } from '@hono/node-server/utils/response';
import type { Response as FetchResponse } from 'node-fetch';
import { type Context, type Visitor, send } from '../../routing.ts';
import { getBody } from '../../request-body.ts';
import {
    cachingAtDepthForOpenRouterClaude,
    cachingSystemPromptForOpenRouter,
    getPromptNames,
    postProcessPrompt,
    type Message,
} from '../../prompt-converters.ts';
import { CHAT_COMPLETION_SOURCES } from '../../constants.ts';
import { getConfigValue, forwardFetchResponse, tryParse, mergeObjectWithYaml, excludeKeysByYaml } from '../../util.ts';

export type ChatBody = ReturnType<typeof getBody<'POST /api/backends/chat-completions/generate'>>;
export type ChatRequest = { user: Visitor; body: ChatBody };
/** Native sources own their credentials. Custom connections can supply their own headers. */
const nativeHeaders =
    /^(authorization|proxy-authorization|x-api-key|api-key|x-goog-api-key|cookie|set-cookie|host|content-length)$/i;

function addHeaders(headers: Record<string, string>, text: string, custom: boolean) {
    const fields: Record<string, unknown> = {};
    mergeObjectWithYaml(fields, text);
    for (const [name, value] of Object.entries(fields)) {
        if (!custom && nativeHeaders.test(name)) continue;
        if (value == null || typeof value === 'object') continue;
        // node-fetch would join differently cased versions of the same header.
        const existing = Object.keys(headers).find((key) => key.toLowerCase() === name.toLowerCase());
        headers[existing ?? name] = String(value);
    }
}

export function customHeaders(text?: string | null, authorization?: string) {
    const headers: Record<string, string> = { 'User-Agent': 'SillyTavern', 'X-Title': 'SillyTavern' };
    if (authorization) headers.Authorization = authorization;
    if (text) addHeaders(headers, text, true);
    return headers;
}

/** Apply overrides after the provider has built its complete payload. */
export function generationOptions(
    input: ChatBody,
    body: Record<string, unknown>,
    headers: Record<string, string>,
    signal: AbortSignal,
) {
    const custom = input.chat_completion_source === CHAT_COMPLETION_SOURCES.CUSTOM;
    const parameters = custom
        ? {
              include_body: input.custom_include_body,
              exclude_body: input.custom_exclude_body,
              include_headers: input.custom_include_headers,
          }
        : input.additional_parameters;
    const stream = body.stream;
    if (parameters?.include_body) mergeObjectWithYaml(body, parameters.include_body);
    if (parameters?.exclude_body) excludeKeysByYaml(body, parameters.exclude_body);
    // The client has already selected a JSON or SSE reader. Allow omitting stream: false.
    if (stream || body.stream !== undefined) body.stream = stream;
    if (custom) Object.assign(headers, customHeaders());
    if (parameters?.include_headers) addHeaders(headers, parameters.include_headers, custom);
    return { method: 'POST', headers, body: JSON.stringify(body), signal };
}

export type ChatTool = { type: string; [key: string]: unknown };
export type FunctionTool = ChatTool & {
    type: 'function';
    function: { name: string; description?: string; parameters?: { $schema?: unknown; properties?: object } };
};

// Provider-specific tools are opaque until a handler selects the function format.
export function isFunctionTool(tool: ChatTool): tool is FunctionTool {
    return tool.type === 'function';
}

type JsonSchema = NonNullable<ChatBody['json_schema']>;

/**
 * Module-scoped Claude caching configuration values.
 */
export const cacheTTL = getConfigValue('claude.extendedTTL', false, 'boolean') ? '1h' : '5m';
export const enableSystemPromptCache = getConfigValue('claude.enableSystemPromptCache', false, 'boolean');
export const cachingAtDepth = (() => {
    const value = getConfigValue('claude.cachingAtDepth', -1, 'number');
    return Number.isInteger(value) && value >= 0 ? value : -1;
})();

// OpenRouter, Electron Hub and NanoGPT use the same inline Claude cache markers.
export function markClaudeCache(messages: ChatBody['messages']) {
    if (!Array.isArray(messages)) return;
    if (enableSystemPromptCache) cachingSystemPromptForOpenRouter(messages as Message[], cacheTTL);
    if (cachingAtDepth !== -1) cachingAtDepthForOpenRouterClaude(messages as Message[], cachingAtDepth, cacheTTL);
}

/**
 * The Node response belongs to the stream from here on, including when the client stops it.
 */
export async function streamReply(c: Context, upstream: FetchResponse) {
    await forwardFetchResponse(upstream, c.env.outgoing);
    return RESPONSE_ALREADY_SENT;
}

/**
 * Providers that return their own JSON directly use HTTP 500 for an upstream rejection.
 */
export async function sendProviderReply(c: Context, upstream: FetchResponse, name: string) {
    if (getBody<'POST /api/backends/chat-completions/generate'>(c).stream) {
        return streamReply(c, upstream);
    }
    if (!upstream.ok) {
        const text = await upstream.text();
        if (['Electron Hub', 'Chutes', 'MiniMax'].includes(name)) {
            console.warn(name + ' returned error: ', text);
        } else {
            console.warn(name + ' API returned error: ' + upstream.status + ' ' + upstream.statusText + ' ' + text);
        }
        return send(c, tryParse(text) ?? { error: text }, 500);
    }
    const data = await upstream.json();
    console.debug(name + ' response:', data);
    return send(c, data);
}

/**
 * A failed connection or unreadable reply here has always returned 200 with an error flag.
 */
export function providerFailure(c: Context) {
    if (!c.env.outgoing.headersSent) {
        return send(c, { error: true });
    }
    c.env.outgoing.end();
    return RESPONSE_ALREADY_SENT;
}

// Opt in only at endpoints that document stream_options.include_usage.
// A reverse proxy can speak a stricter dialect than the selected source.
export function streamUsage(request: ChatRequest) {
    return request.body.stream && !request.body.reverse_proxy ? { include_usage: true } : undefined;
}

/**
 * Providers with JSON mode only need the schema in the prompt.
 */
export function setJsonObjectFormat(bodyParams: Record<string, unknown>, messages: unknown[], jsonSchema: JsonSchema) {
    bodyParams.response_format = {
        type: 'json_object',
    };
    messages.push(schemaMessage(jsonSchema));
}

export function schemaMessage(jsonSchema: JsonSchema) {
    return {
        role: 'user',
        content: `JSON schema for the response:\n${JSON.stringify(jsonSchema.value, null, 4)}`,
    };
}

/**
 * Mark rewritten prompts before sending JSON or SSE. Their usage is for display only.
 */
export function processMessages(request: ChatRequest, c: Context, type: string) {
    c.env.outgoing.setHeader('X-Prompt-Transformed', '1');
    return postProcessPrompt(request.body.messages as Message[], type, getPromptNames(request.body));
}

export function promptRoles(messages: ChatBody['messages']) {
    return Array.isArray(messages) ? messages.map((message) => (message as Pick<Message, 'role'>).role) : [];
}

/**
 * Converters mutate the input. Compare against the original roles after
 * conversion to catch both merged turns and prefills rewritten as user input.
 */
export function checkPromptRoles(c: Context, roles: string[], messages: Pick<Message, 'role'>[], systems = 0) {
    if (
        roles.length !== messages.length + systems ||
        messages.some(({ role }, i) => roles[i + systems] !== (role === 'model' ? 'assistant' : role))
    ) {
        c.env.outgoing.setHeader('X-Prompt-Transformed', '1');
    }
}

/** Providers differ on whether the description is part of the schema request. */
export function schemaFormat(schema: JsonSchema, includeDescription = false) {
    const { name, description, value, strict } = schema;
    return {
        type: 'json_schema' as const,
        json_schema: includeDescription
            ? { name, description, schema: value, strict: strict ?? true }
            : { name, strict: strict ?? true, schema: value },
    };
}
