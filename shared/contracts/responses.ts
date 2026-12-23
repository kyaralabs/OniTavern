import * as z from 'zod/mini';
import type { pages, privateRoutes, usersPublic } from '../../src/schemas/index.ts';

// Keep the full set of request schemas out of the browser bundle.
export type Requests = typeof pages & typeof usersPublic & typeof privateRoutes;

const version = z.object({
    agent: z.string(),
    pkgVersion: z.string(),
    gitRevision: z.nullable(z.string()),
    gitBranch: z.nullable(z.string()),
    commitDate: z.nullable(z.string()),
    isLatest: z.boolean(),
});

// Settings and presets travel as the original JSON text. The other lists contain user-supplied JSON values.
const settingsResponse = z.object({
    settings: z.string(),
    world_names: z.array(z.string()),
    openai_settings: z.array(z.string()),
    openai_setting_names: z.array(z.string()),
    themes: z.array(z.unknown()),
    quickReplyPresets: z.array(z.unknown()),
    reasoning: z.array(z.unknown()),
    enable_extensions: z.boolean(),
    enable_accounts: z.boolean(),
    request_compression: z.object({
        enabled: z.boolean(),
        minPayloadSize: z.number(),
        maxPayloadSize: z.number(),
        timeout: z.number(),
    }),
});

const timestamp = z.union([z.string(), z.number()]);
const recentChat = z.looseObject({
    file_id: z.string(),
    file_name: z.string(),
    file_size: z.string(),
    avatar: z.optional(z.string()),
    group: z.optional(z.union([z.string(), z.number()])),
    chat_items: z.int(),
    match: z.boolean(),
    // Both come from the last JSONL row. A malformed preview must not hide the other chats.
    mes: z.catch(z.string(), ''),
    last_mes: z.catch(timestamp, ''),
});

// The server returns the original JSONL objects, including headers and legacy fields.
// Validate display fields one row at a time so an unrecognized row cannot hide the rest.
const chatRows = z.array(z.looseObject({}));
const flag = z.nullish(z.union([z.boolean(), z.number(), z.string()]));
export const chatRow = z.looseObject({
    user_name: z.nullish(z.string()),
    character_name: z.nullish(z.string()),
    chat_metadata: z.nullish(z.looseObject({})),
    name: z.nullish(z.string()),
    mes: z.nullish(z.string()),
    send_date: z.nullish(timestamp),
    is_user: flag,
    is_system: flag,
    original_avatar: z.nullish(z.string()),
    force_avatar: z.nullish(z.string()),
    extra: z.nullish(z.looseObject({})),
});

export const responses = {
    'GET /csrf-token': z.object({
        status: z.literal(200),
        body: z.object({ token: z.union([z.literal('disabled'), z.string().check(z.regex(/^[a-f0-9]{64}$/))]) }),
    }),
    'GET /version': z.object({ status: z.literal(200), body: version }),
    'POST /api/ping': z.object({ status: z.literal(204), body: z.undefined() }),
    'POST /api/settings/get': z.object({ status: z.literal(200), body: settingsResponse }),
    'POST /api/settings/save': z.object({ status: z.literal(200), body: z.object({ result: z.literal('ok') }) }),
    'POST /api/chats/recent': z.object({ status: z.literal(200), body: z.array(recentChat) }),
    // The first request for a missing character directory returns {} instead of [].
    'POST /api/chats/get': z.object({ status: z.literal(200), body: z.union([chatRows, z.strictObject({})]) }),
    'POST /api/chats/group/get': z.object({ status: z.literal(200), body: chatRows }),
} satisfies Partial<Record<keyof Requests, z.ZodMiniType>>;

export type Route = keyof typeof responses;
export type Reply<R extends Route> = z.output<(typeof responses)[R]>['body'];

// Login, CSRF and body parsing can all refuse a request before the route runs.
const refusal = z.object({
    status: z.int().check(z.minimum(400), z.maximum(599)),
    body: z.union([z.string(), z.looseObject({ error: z.string() })]),
});

/** Both fetch and the contract tests supply decompressed, unmodified response bodies. */
export function readResponse<R extends Route>(route: R, status: number, contentType: string, text: string) {
    const body: unknown =
        contentType.split(';')[0].trim().toLowerCase() === 'application/json'
            ? JSON.parse(text)
            : status === 204 && text === ''
              ? undefined
              : text;
    if (status >= 400) return { ok: false as const, ...refusal.parse({ status, body }) };
    const reply = responses[route].parse({ status, body });
    return { ok: true as const, body: reply.body as Reply<R> };
}
