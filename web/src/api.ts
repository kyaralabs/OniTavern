import type { GenerationRequest } from '#shared/generation-parameters.ts';
import type { z } from 'zod';
import { attachmentUrl } from './attachments.ts';
import { fields, string } from './fields.ts';
import { noticeOnce } from './notice.ts';
import {
    chatRevision,
    completionRoute,
    readResponse,
    type Reply,
    type Requests,
    type Route,
} from '../../shared/contracts/responses.ts';

type Body<T> = T extends { body: infer B extends z.ZodType } ? z.input<B> : never;
type Options<T> = { signal?: AbortSignal; headers?: HeadersInit } & (T extends { query: infer Q extends z.ZodType }
    ? { query?: z.input<Q> }
    : { query?: never }) &
    (T extends { file: infer F extends z.ZodType }
        ? { body: FormData | (undefined extends z.input<F> ? Body<T> : never) }
        : T extends { body: z.ZodType }
          ? { body: Body<T> }
          : { body?: never });

let token: Promise<string> | undefined;

// Concurrent posts must start one session. Cancelling one caller must not cancel the others.
function csrfToken(signal?: AbortSignal) {
    token ??= api('GET /csrf-token', {}).then(
        (reply) => reply.token,
        (error) => {
            token = undefined;
            throw error;
        },
    );
    if (!signal) return token;
    const pending = token;
    return new Promise<string>((resolve, reject) => {
        const cancel = () => reject(signal.reason);
        signal.addEventListener('abort', cancel, { once: true });
        pending.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
    });
}

function encodeBody(body: unknown, headers: Headers) {
    // The browser supplies the multipart boundary.
    if (body === undefined || body instanceof FormData) return body;
    headers.set('Content-Type', 'application/json');
    return JSON.stringify(body);
}

async function request(
    route: Route,
    options: { body?: unknown; query?: unknown; signal?: AbortSignal; headers?: HeadersInit },
) {
    const [method, path] = route.split(' ');
    const url = new URL(path, location.origin);
    for (const [key, value] of Object.entries(options.query ?? {})) {
        if (value !== undefined) url.searchParams.set(key, String(value));
    }

    const { signal } = options;
    signal?.throwIfAborted();
    const headers = new Headers(options.headers);
    if (method === 'POST') headers.set('X-CSRF-Token', await csrfToken(signal));
    const response = await fetch(url, {
        method,
        headers,
        signal,
        body: encodeBody(options.body, headers),
        cache: 'no-store',
    });

    // A login change can invalidate the token. Never replay a write automatically.
    if (response.status === 403) token = undefined;
    return response;
}

async function decode<R extends Route>(route: R, response: Response): Promise<Reply<R>> {
    const reply = await readResponse(route, response);
    if (!reply.ok) {
        const message = route.startsWith('POST /api/users/') && string(fields(reply.body).error);
        throw new Error(message || `${route} failed (HTTP ${reply.status})`, { cause: reply.status });
    }
    return reply.body;
}

export async function api<R extends Exclude<Route, typeof completionRoute>>(
    route: R,
    options: Options<Requests[R]>,
): Promise<Reply<R>> {
    return decode(route, await request(route, options));
}

// Validate the full chat once as the writer reads it.
export function readChat(response: Response) {
    return decode(
        response.url.endsWith('/api/chats/group/get') ? 'POST /api/chats/group/get' : 'POST /api/chats/get',
        response,
    );
}

// The shared writer handles conflicts and retries itself and needs the original response.
export async function postChat(
    path: string,
    body: object,
    options: { headers: Record<string, string>; signal?: AbortSignal },
) {
    if (
        path !== '/api/chats/get' &&
        path !== '/api/chats/group/get' &&
        path !== '/api/chats/save' &&
        path !== '/api/chats/group/save' &&
        path !== '/api/chats/patch'
    ) {
        throw new Error('Unsupported chat operation');
    }
    const route = `POST ${path}` as const;
    const response = await request(route, { ...options, body });
    if (response.ok) {
        chatRevision.parse(response.headers.get('X-Chat-Revision'));
        if (!path.endsWith('/get')) await decode(route, response.clone());
    }
    return response;
}

export async function sendCompletion(body: GenerationRequest, signal: AbortSignal) {
    // Both chat turns and scripts can apply a saved image-generation preset.
    if (body.request_images) {
        noticeOnce('Image generation is unavailable. Your request will use text output.');
        body = { ...body, request_images: false };
    }
    const response = await request(completionRoute, { body, signal });
    // Let the shared SSE reader consume the live stream. Cloning it would buffer the reply and delay cancellation.
    if (response.ok && !body.stream) await decode(completionRoute, response.clone());
    return response;
}

// This exchange goes directly to OpenRouter, without the app's session headers.
export async function exchangeOpenRouterCode(code: string, verifier: string) {
    const response = await fetch('https://openrouter.ai/api/v1/auth/keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: 'S256' }),
        signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) throw new Error('OpenRouter declined the code.');
    const reply = await response.json();
    if (typeof reply?.key !== 'string' || !reply.key.trim()) throw new Error('Missing OpenRouter key.');
    return reply.key;
}

export async function fetchAttachment(path: string, signal?: AbortSignal) {
    const url = attachmentUrl(path);
    if (!url) throw new Error('Attachment unavailable.');
    const response = await fetch(url, { signal, cache: 'force-cache' });
    if (!response.ok) throw new Error('Attachment unavailable.');
    return response;
}
