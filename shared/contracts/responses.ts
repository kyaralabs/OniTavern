import * as z from 'zod/mini';
import type { pages, privateRoutes, usersPublic } from '../../src/schemas/index.ts';
import { cardDetails } from './character.ts';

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
const groupId = z.union([z.string(), z.number()]);
const recentChat = z.looseObject({
    file_id: z.string(),
    file_name: z.string(),
    file_size: z.string(),
    avatar: z.optional(z.string()),
    group: z.optional(groupId),
    chat_items: z.int(),
    match: z.boolean(),
    // Both come from the last JSONL row. A malformed preview must not hide the other chats.
    mes: z.catch(z.string(), ''),
    last_mes: z.catch(timestamp, ''),
});
const chatList = z.object({ status: z.literal(200), body: z.array(recentChat) });
const chatMatch = z.object({
    file_name: z.string(),
    file_size: z.string(),
    message_count: z.int(),
    preview_message: z.catch(z.string(), ''),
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

// Group files are read as-is. Validate each one before editing, keeping extra fields
// and leaving every ID available to tag cleanup even if another field is malformed.
const groupNumber = z.nullish(
    z.union([z.number(), z.string().check(z.refine((value) => Number.isFinite(Number(value))))]),
);
const memberNames = z.nullish(z.array(z.string()));
export const groupDetails = z.looseObject({
    id: groupId,
    name: z.nullish(z.string()),
    members: memberNames,
    avatar_url: z.nullish(z.string()),
    allow_self_responses: flag,
    hideMutedSprites: flag,
    activation_strategy: groupNumber,
    generation_mode: groupNumber,
    disabled_members: memberNames,
    fav: flag,
    chat_id: z.nullish(groupId),
    chats: z.nullish(z.array(groupId)),
    auto_mode_delay: groupNumber,
    generation_mode_join_prefix: z.nullish(z.string()),
    generation_mode_join_suffix: z.nullish(z.string()),
    date_added: z.optional(z.number()),
    create_date: z.optional(z.string()),
    date_last_chat: z.optional(z.number()),
    chat_size: z.optional(z.number()),
});

// Full, shallow and compact lists all include the same card identity.
const listedCharacter = z.object({
    avatar: z.string(),
    name: cardDetails.shape.name,
    chat: cardDetails.shape.chat,
    date_added: z.number(),
    date_last_chat: z.number(),
    // A card can store any extension value. A malformed favourite must not hide the library.
    fav: z.catch(flag, false),
});
const characterCard = z.looseObject({ ...cardDetails.shape, avatar: z.string(), date_added: z.number() });
// An unreadable card still has a successful response with just its empty statistics.
const unreadableCard = z.strictObject({
    date_added: z.literal(0),
    date_last_chat: z.literal(0),
    chat_size: z.literal(0),
});
export const chatRevision = z.union([z.literal('new'), z.hash('sha256')]);
const saved = z.object({ status: z.literal(200), body: z.object({ ok: z.literal(true) }) });
const ok = z.object({ status: z.literal(200), body: z.literal('OK') });
const savedName = z.object({ status: z.literal(200), body: z.object({ name: z.string() }) });
const resultOk = z.object({ status: z.literal(200), body: z.object({ result: z.literal('ok') }) });
const nanoProviders = z.object({ supportsProviderSelection: z.boolean(), providers: z.array(z.string()) });
const uploaded = z.object({ status: z.literal(200), body: z.object({ path: z.string().check(z.minLength(1)) }) });
// Existing indexes can contain numeric strings. Single-collection searches apply
// the threshold to metadata only, so the two arrays can have different lengths.
const vectorNumber = z.pipe(z.union([z.number(), z.string()]), z.coerce.number());
const vectorMatches = z.object({
    hashes: z.array(z.number()),
    metadata: z.array(z.object({ hash: vectorNumber, text: z.string(), index: vectorNumber })),
});
const backgroundChanged = z.object({ status: z.literal(200), body: z.literal('ok') });
const backgroundFolder = z.object({ id: z.string(), name: z.string(), thumbnailFile: z.nullable(z.string()) });
const savedFolder = z.object({ status: z.literal(200), body: backgroundFolder });
const folderIds = z.array(z.string());
// A folder assignment can create an index entry before the image has been read.
const imageMetadata = z.object({
    folderIds,
    hash: z.optional(z.string()),
    aspectRatio: z.optional(z.number()),
    isAnimated: z.optional(z.boolean()),
    dominantColor: z.optional(z.string()),
    addedTimestamp: z.optional(z.number()),
    thumbnailResolution: z.optional(z.number()),
    mtime: z.optional(z.number()),
});
// Providers can send a PNG as octet-stream or JSON as plain text. The filename chooses the importer.
const linkedContent = z.object({
    status: z.literal(200),
    contentType: z.string().check(z.regex(/^[^/\s]+\/[^/\s]+$/)),
    body: z.object({ type: z.enum(['character', 'lorebook']), file: z.file().check(z.minSize(1)) }),
});
const bulkUpdate = z.object({
    updated: z.array(z.string()),
    skipped: z.array(z.string()),
    failed: z.array(z.string()),
});

// Timed effects hash the serialized entry. Validate without rebuilding it in schema key order.
const entryFields = z.looseObject({
    uid: z.number(),
    content: z.optional(z.string()),
    order: z.optional(z.union([z.number(), z.string()])),
});
const bookFields = z.looseObject({
    entries: z.union([z.record(z.string(), entryFields), z.array(entryFields)]),
});
export const worldBook = z.custom<z.output<typeof bookFields>>((book) => bookFields.safeParse(book).success);
// Hand-installed files can return a scalar, a list or an empty body. A missing book returns { entries: {} }.
const nonBook = z.pipe(
    z.union([z.string(), z.number(), z.boolean(), z.array(z.unknown())]),
    z.transform(() => null),
);

const secret = z.object({ id: z.string(), value: z.string(), label: z.nullish(z.string()), active: z.boolean() });
const usage = z.nullable(
    z.object({ used: z.number(), remaining: z.number(), percentUsed: z.number(), resetAt: z.number() }),
);
const noContent = z.object({ status: z.literal(204), body: z.undefined() });
const account = z.object({ handle: z.string(), name: z.string() });
const loginChoice = z.extend(account, { avatar: z.string(), password: z.boolean() });

// Each provider supplies different metadata. A missing or malformed hint must
// not hide the rest of the model list or change a saved model selection.
function hint<T extends z.ZodMiniType>(type: T) {
    return z.catch(z.optional(type), undefined);
}
const modalities = hint(z.array(z.string()));
const model = z.object({
    id: z.string(),
    name: hint(z.string()),
    type: hint(z.string()),
    endpoints: modalities,
    features: modalities,
    supported_features: modalities,
    supported_parameters: modalities,
    tools: hint(z.boolean()),
    supports_tools: hint(z.boolean()),
    input_modalities: modalities,
    architecture: hint(z.object({ input_modalities: modalities })),
    capabilities: hint(
        z.object({
            completion_chat: hint(z.boolean()),
            function_calling: hint(z.boolean()),
            vision: hint(z.boolean()),
        }),
    ),
    metadata: hint(
        z.object({
            supported_reasoning_efforts: modalities,
            function_call: hint(z.boolean()),
            vision: hint(z.boolean()),
        }),
    ),
    supports_image_in: hint(z.boolean()),
    supports_image_input: hint(z.boolean()),
    inputTokenLimit: hint(z.number()),
    maxTemperature: hint(z.number()),
    tokens: hint(z.number()),
    context_length: hint(z.number()),
    context_window: hint(z.number()),
    max_context_length: hint(z.number()),
    info: hint(z.object({ name: hint(z.string()), developer: hint(z.string()), contextLength: hint(z.number()) })),
    properties: hint(z.array(z.object({ property_id: z.string(), value: z.string() }))),
    pricing: hint(z.record(z.string(), z.catch(z.union([z.number(), z.string()]), ''))),
});
const modelStatus = z.union([
    z.object({ error: z.union([z.literal(true), z.string(), z.looseObject({})]), bypass: z.optional(z.boolean()) }),
    z.object({ data: z.array(z.catch(z.nullable(model), null)) }),
    // Cohere returns its own list. Its picker uses the built-in choices.
    z.object({ models: z.array(z.unknown()) }),
]);

export const completionRoute = 'POST /api/backends/chat-completions/generate';
// Provider errors can also arrive with HTTP 200, including partway through a stream.
const providerError = z.union([
    z.looseObject({ error: z.union([z.string(), z.boolean(), z.looseObject({})]) }),
    z.looseObject({ message: z.string() }),
    z.looseObject({ detail: z.unknown() }),
]);
const completionText = z.looseObject({
    content: z.nullish(z.union([z.string(), z.array(z.looseObject({}))])),
    reasoning_content: z.nullish(z.string()),
});
const choice = z.union([z.looseObject({ message: completionText }), z.looseObject({ text: z.string() })]);
const completion = z.looseObject({ choices: z.array(choice) });
const cohere = z.looseObject({
    message: z.union([
        z.looseObject({ content: z.array(z.looseObject({ text: z.string() })) }),
        z.looseObject({ tool_plan: z.string() }),
        z.looseObject({ tool_calls: z.union([z.looseObject({}), z.array(z.looseObject({}))]) }),
    ]),
});
export const completionFrame = z.union([
    z.looseObject({ choices: z.array(z.union([z.looseObject({ delta: completionText }), choice])) }),
    providerError,
]);

export const responses = {
    'GET /csrf-token': z.object({
        status: z.literal(200),
        body: z.object({ token: z.union([z.literal('disabled'), z.string().check(z.regex(/^[a-f0-9]{64}$/))]) }),
    }),
    'GET /version': z.object({ status: z.literal(200), body: version }),
    'GET /api/users/me': z.object({ status: z.literal(200), body: account }),
    'POST /api/users/list': z.union([z.object({ status: z.literal(200), body: z.array(loginChoice) }), noContent]),
    'POST /api/users/login': z.object({ status: z.literal(200), body: z.object({ handle: z.string() }) }),
    'POST /api/users/logout': noContent,
    'POST /api/users/recover-step1': noContent,
    'POST /api/users/recover-step2': noContent,
    'POST /api/ping': noContent,
    'POST /api/settings/get': z.object({ status: z.literal(200), body: settingsResponse }),
    'POST /api/settings/save': resultOk,
    'POST /api/themes/save': ok,
    'POST /api/themes/delete': ok,
    'POST /api/quick-replies/save': ok,
    'POST /api/quick-replies/delete': ok,
    'POST /api/presets/save': savedName,
    'POST /api/presets/delete': ok,
    'POST /api/presets/restore': z.object({
        status: z.literal(200),
        body: z.object({ isDefault: z.boolean(), preset: z.looseObject({}) }),
    }),
    'POST /api/secrets/settings': z.object({
        status: z.literal(200),
        body: z.object({ allowKeysExposure: z.boolean() }),
    }),
    'POST /api/secrets/read': z.object({
        status: z.literal(200),
        body: z.record(z.string(), z.nullable(z.array(secret))),
    }),
    'POST /api/secrets/write': z.object({ status: z.literal(200), body: z.object({ id: z.uuid() }) }),
    'POST /api/secrets/find': z.object({ status: z.literal(200), body: z.object({ value: z.string() }) }),
    'POST /api/secrets/rotate': noContent,
    'POST /api/secrets/rename': noContent,
    'POST /api/secrets/delete': noContent,
    'POST /api/openrouter/credits': z.object({
        status: z.literal(200),
        body: z.object({ remaining: z.number(), total_credits: z.number(), total_usage: z.number() }),
    }),
    'POST /api/nanogpt/credits': z.object({
        status: z.literal(200),
        body: z.object({
            usd_balance: z.number(),
            nano_balance: z.number(),
            subscription: z.nullable(
                z.object({
                    active: z.literal(true),
                    state: z.string(),
                    allowOverage: z.boolean(),
                    period: z.object({ currentPeriodEnd: z.string() }),
                    limits: z.object({
                        weeklyInputTokens: z.number(),
                        dailyInputTokens: z.number(),
                        dailyImages: z.number(),
                    }),
                    weekly_tokens: usage,
                    daily_tokens: usage,
                    daily_images: usage,
                }),
            ),
        }),
    }),
    'POST /api/avatars/get': z.object({ status: z.literal(200), body: z.array(z.string()) }),
    'POST /api/avatars/upload': uploaded,
    'POST /api/avatars/delete': resultOk,
    'POST /api/worldinfo/get': z.object({ status: z.literal(200), body: z.union([worldBook, nonBook]) }),
    'POST /api/worldinfo/edit': saved,
    'POST /api/worldinfo/rename': saved,
    'POST /api/worldinfo/import': savedName,
    'POST /api/worldinfo/delete': ok,
    'POST /api/characters/all': z.object({ status: z.literal(200), body: z.array(listedCharacter) }),
    'POST /api/characters/get': z.object({ status: z.literal(200), body: z.union([characterCard, unreadableCard]) }),
    'POST /api/characters/create': z.object({ status: z.literal(200), body: z.string().check(z.endsWith('.png')) }),
    'POST /api/characters/edit': ok,
    'POST /api/characters/edit-avatar': ok,
    'POST /api/characters/rename': z.object({
        status: z.literal(200),
        body: z.object({ avatar: z.string().check(z.endsWith('.png')) }),
    }),
    'POST /api/characters/delete': ok,
    'POST /api/characters/import': z.object({
        status: z.literal(200),
        body: z.union([
            z.object({ file_name: z.string().check(z.minLength(1)) }),
            z.object({ error: z.literal(true) }),
        ]),
    }),
    'POST /api/characters/export': z.object({
        status: z.literal(200),
        contentType: z.enum(['image/png', 'application/json']),
        body: z.instanceof(Blob).check(z.minSize(1)),
    }),
    'POST /api/content/importurl': linkedContent,
    'POST /api/content/importuuid': linkedContent,
    'POST /api/characters/duplicate': z.object({
        status: z.literal(200),
        body: z.union([z.object({ path: z.string().check(z.endsWith('.png')) }), z.object({ error: z.literal(true) })]),
    }),
    'POST /api/characters/merge-attributes': z.object({
        status: z.literal(200),
        body: z.union([z.literal('OK'), bulkUpdate]),
    }),
    'POST /api/groups/all': z.object({ status: z.literal(200), body: z.array(z.looseObject({ id: groupId })) }),
    'POST /api/groups/create': z.object({ status: z.literal(200), body: groupDetails }),
    'POST /api/groups/edit': saved,
    'POST /api/groups/delete': saved,
    // OpenRouter can return a nameless endpoint as a null entry.
    'POST /api/openrouter/models/providers': z.object({
        status: z.literal(200),
        body: z.array(z.nullable(z.string())),
    }),
    'POST /api/nanogpt/models/providers': z.object({ status: z.literal(200), body: nanoProviders }),
    'POST /api/backups/chat/get': chatList,
    'POST /api/backups/chat/download': z.object({ status: z.literal(200), body: z.string() }),
    'POST /api/chats/recent': chatList,
    'POST /api/chats/search': z.object({ status: z.literal(200), body: z.array(chatMatch) }),
    'POST /api/chats/rename': z.object({
        status: z.literal(200),
        body: z.object({ ok: z.literal(true), sanitizedFileName: z.string() }),
    }),
    'POST /api/chats/delete': saved,
    'POST /api/chats/export': z.object({
        status: z.literal(200),
        body: z.object({ message: z.string(), result: z.string() }),
    }),
    // The first request for a missing character directory returns {} instead of [].
    'POST /api/chats/get': z.object({ status: z.literal(200), body: z.union([chatRows, z.strictObject({})]) }),
    'POST /api/chats/group/get': z.object({ status: z.literal(200), body: chatRows }),
    'POST /api/chats/group/save': saved,
    'POST /api/chats/group/delete': saved,
    'POST /api/chats/group/import': z.object({
        status: z.literal(200),
        body: z.union([z.object({ res: z.string().check(z.minLength(1)) }), z.object({ error: z.literal(true) })]),
    }),
    'POST /api/chats/save': saved,
    'POST /api/chats/patch': saved,
    'POST /api/files/upload': uploaded,
    'POST /api/files/delete': ok,
    'POST /api/vector/list': z.object({ status: z.literal(200), body: z.array(z.number()) }),
    'POST /api/vector/insert': ok,
    'POST /api/vector/delete': ok,
    'POST /api/vector/purge': ok,
    'POST /api/vector/query': z.object({ status: z.literal(200), body: vectorMatches }),
    'POST /api/vector/query-multi': z.object({ status: z.literal(200), body: z.record(z.string(), vectorMatches) }),
    'POST /api/backends/kobold/embed': z.object({
        status: z.literal(200),
        body: z.object({
            model: z.string().check(z.minLength(1)),
            // The server forwards invalid rows too. Keep their place so callers can reject the batch.
            embeddings: z.array(z.catch(z.array(z.number()), [])),
        }),
    }),
    'POST /api/images/upload': uploaded,
    'POST /api/images/delete': ok,
    'POST /api/backgrounds/all': z.object({
        status: z.literal(200),
        body: z.object({
            images: z.array(z.object({ filename: z.string(), isAnimated: z.boolean() })),
            config: z.object({ width: z.number(), height: z.number() }),
        }),
    }),
    'POST /api/backgrounds/folders': z.object({
        status: z.literal(200),
        body: z.object({
            folders: z.array(backgroundFolder),
            imageFolderMap: z.record(z.string(), folderIds),
        }),
    }),
    'POST /api/backgrounds/upload': z.object({ status: z.literal(200), body: z.string().check(z.minLength(1)) }),
    'POST /api/backgrounds/rename': backgroundChanged,
    'POST /api/backgrounds/delete': backgroundChanged,
    'POST /api/image-metadata/all': z.object({
        status: z.literal(200),
        body: z.object({
            version: z.number(),
            images: z.record(z.string(), imageMetadata),
            folders: z.optional(z.array(backgroundFolder)),
        }),
    }),
    'POST /api/image-metadata/folders/create': savedFolder,
    'POST /api/image-metadata/folders/update': savedFolder,
    'POST /api/image-metadata/folders/assign': saved,
    'POST /api/image-metadata/folders/unassign': saved,
    'POST /api/image-metadata/folders/delete': saved,
    'POST /api/backends/chat-completions/status': z.object({ status: z.literal(200), body: modelStatus }),
    [completionRoute]: z.object({ status: z.literal(200), body: z.union([completion, cohere, providerError]) }),
} satisfies Partial<Record<keyof Requests, z.ZodMiniType>>;

export type Route = keyof typeof responses;
export type Reply<R extends Route> = z.output<(typeof responses)[R]>['body'];

// Login, CSRF and body parsing can all refuse a request before the route runs.
const refusal = z.object({
    status: z.int().check(z.minimum(400), z.maximum(599)),
    body: z.union([z.string(), z.looseObject({ error: z.string() })]),
});
const message = z.object({ message: z.string() });
const routeErrors: Partial<Record<Route, z.ZodMiniType>> = {
    'POST /api/characters/all': z.object({ overflow: z.boolean(), error: z.literal(true) }),
    'POST /api/characters/merge-attributes': message,
    'POST /api/chats/rename': z.object({ error: z.literal(true) }),
    'POST /api/nanogpt/models/providers': nanoProviders,
    'POST /api/chats/export': message,
    'POST /api/backends/chat-completions/status': providerError,
    [completionRoute]: providerError,
};

function attachmentName(disposition: string, encoded: boolean) {
    const utf8 = "attachment; filename*=UTF-8''";
    if (disposition.startsWith(utf8)) return decodeURIComponent(disposition.slice(utf8.length));
    const name = /^attachment; filename="(.+)"$/.exec(disposition)?.[1];
    if (!name) throw new Error('Missing attachment name.');
    // URL downloads use encodeURI. ID downloads can include literal percent sequences.
    return encoded ? decodeURIComponent(name) : name;
}

/** Both fetch and the contract tests supply decompressed, unmodified response bodies. */
export async function readResponse<R extends Route>(route: R, response: Response) {
    const { status, headers } = response;
    const contentType = (headers.get('Content-Type') ?? '').split(';')[0].trim().toLowerCase();
    let body: unknown;
    if (response.ok && route === 'POST /api/characters/export') {
        // Preserve the server's exact bytes, including whitespace in JSON exports.
        body = await response.blob();
    } else if (response.ok && (route === 'POST /api/content/importurl' || route === 'POST /api/content/importuuid')) {
        const name = attachmentName(headers.get('Content-Disposition') ?? '', route === 'POST /api/content/importurl');
        const blob = await response.blob();
        body = { type: headers.get('X-Custom-Content-Type'), file: new File([blob], name, { type: blob.type }) };
    } else {
        const text = await response.text();
        body =
            contentType === 'application/json' || (route === completionRoute && status === 200 && text.startsWith('{'))
                ? JSON.parse(text)
                : status === 204 && text === ''
                  ? undefined
                  : text;
    }
    if (status >= 400) {
        const error = routeErrors[route]?.safeParse(body);
        if (error?.success) return { ok: false as const, status, body: error.data };
        return { ok: false as const, ...refusal.parse({ status, body }) };
    }
    const reply = responses[route].parse({ status, contentType, body });
    return { ok: true as const, body: reply.body as Reply<R> };
}
