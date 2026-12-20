import { RESPONSE_ALREADY_SENT } from '@hono/node-server/utils/response';
import type { Response as FetchResponse } from 'node-fetch';
import { type Context, type Visitor, send } from '../../routing.ts';
import { getBody } from '../../request-body.ts';
import { getPromptNames, postProcessPrompt, type Message } from '../../prompt-converters.ts';
import { getConfigValue, forwardFetchResponse, tryParse } from '../../util.ts';

export type ChatBody = ReturnType<typeof getBody<'POST /api/backends/chat-completions/generate'>>;
export type ChatRequest = { user: Visitor; body: ChatBody };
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
