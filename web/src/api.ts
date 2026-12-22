import type { z } from 'zod';
import { readResponse, type Reply, type Requests, type Route } from '../../shared/contracts/responses.ts';

type Options<T> = { signal?: AbortSignal } & (T extends { query: infer Q extends z.ZodType }
    ? { query?: z.input<Q> }
    : { query?: never }) &
    (T extends { file: z.ZodType }
        ? { body: FormData }
        : T extends { body: infer B extends z.ZodType }
          ? { body: z.input<B> }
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

export async function api<R extends Route>(route: R, options: Options<Requests[R]>): Promise<Reply<R>> {
    const [method, path] = route.split(' ');
    const url = new URL(path, location.origin);
    for (const [key, value] of Object.entries(options.query ?? {})) {
        if (value !== undefined) url.searchParams.set(key, String(value));
    }

    const { signal } = options;
    signal?.throwIfAborted();
    const headers = new Headers();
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
    const text = await response.text();
    const reply = readResponse(route, response.status, response.headers.get('Content-Type') ?? '', text);
    if (!reply.ok) throw new Error(`${route} failed (HTTP ${reply.status})`, { cause: reply.status });
    return reply.body;
}
