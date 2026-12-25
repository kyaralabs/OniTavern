/**
 * The differences between the reference server and the working tree that were decided, each with its reason. A
 * contract test fails on any difference that is not listed here.
 *
 * An entry names the routes it is for and settles the difference: `settle` gets what both servers answered and
 * makes the two equal where they differ in the accepted way, and only there. What a user or a host can notice is
 * also in `.github/INCOMPATIBILITIES.md`.
 *
 * The list is emptied when `reference.json` moves to a commit that has the changes.
 */

import { readFileSync, unlinkSync } from 'node:fs';
import { STATUS_CODES } from 'node:http';
import path from 'node:path';
import process from 'node:process';
import { isDeepStrictEqual } from 'node:util';
import { gunzipSync } from 'node:zlib';
import escapeRegExp from 'lodash/escapeRegExp.js';
import { expect } from 'vitest';

import type { Description } from './util/describe.ts';

interface AcceptedDifference {
    reason: string;
    /** Match a request such as POST /api/characters/rename. */
    routes: RegExp;
    settle(
        reference: Description,
        candidate: Description,
        request: { path: string; headers: Record<string, string>; body?: Buffer },
    ): void;
}

export interface ConfigOverrides extends Record<string, unknown> {
    performance?: {
        lazyLoadCharacters?: boolean | 'auto';
        requestCompression?: { enabled?: boolean };
    };
}

type Settings = Description<{ request_compression?: { enabled: boolean }; movingUIPresets?: unknown }>;

/**
 * Only the reference rebuilds missing lifetime statistics at startup and on POST /api/stats/recreate.
 * Check and undo just that write so existing files and all candidate writes still compare in full.
 */
export function undoStatsRecount(userDirectory: string) {
    const file = path.join(userDirectory, 'stats.json');
    expect(JSON.parse(readFileSync(file, 'utf8')).timestamp).toBeTypeOf('number');
    unlinkSync(file);
}

// POST /api/characters/import writes these dates to disk only. Sal chose to keep the ISO
// creation times that the reference lost to Number() in Pip.byaf's mixed chat.
export const PIP_CHAT_DATES = {
    reference: [null, null],
    candidate: ['2025-01-01T10:00:00.000Z', '2025-01-01T10:00:09.000Z'],
};

// Leave these unset in the route probes. Only null entries may differ in the reference response.
export const RETIRED_SECRET_KEYS = [
    'api_key_azure_tts',
    'minimax_group_id',
    'volcengine_app_id',
    'volcengine_access_key',
    'api_key_stability',
    'api_key_huggingface',
    'api_key_bfl',
    'api_key_falai',
    'api_key_comfy_runpod',
];

/** The ETag that Express gives a body: its length, then a hash of it. */
const BODY_ETAG = /^W\/"[0-9a-f]+-[A-Za-z0-9+/]{27}"$/;

// Keep the full mount below /api/, so moving /api/backends/kobold grants nothing to its siblings.
const API_MOUNTS = String(process.env.CONTRACT_HONO_MOUNTS)
    .split('\n')
    .filter((mount) => mount.startsWith('/api/'))
    .map((mount) => escapeRegExp(mount.slice('/api/'.length)))
    .join('|');

/** Makes the answer of the reference the one of the candidate, where the whole answer is the accepted difference. */
function takeCandidate(reference: Description, candidate: Description) {
    Object.keys(reference).forEach((key) => delete reference[key as keyof Description]);
    Object.assign(reference, structuredClone(candidate));
}

/** Whether it is the answer of `@hono/node-server` to a request it refuses: 400 and nothing else */
const isRefusal = (candidate: Description) =>
    candidate.status === 400 &&
    candidate.statusText === 'Bad Request' &&
    candidate.body === '' &&
    isDeepStrictEqual(candidate.headers, {
        connection: ['close'],
        date: ['<date>'],
        'transfer-encoding': ['chunked'],
    });

/** Account only for the bytes removed from a JSON response whose length was not masked. */
function adjustJsonLength(reference: Description, before: number) {
    if (reference.headers && reference.headers['content-length']?.[0] === String(before)) {
        reference.headers['content-length'][0] = String(Buffer.byteLength(JSON.stringify(reference.body.json)));
    }
}

/** Only missing configuration keys receive the new defaults. Leave explicit host choices under comparison. */
export function configDefaults(text: string, config?: ConfigOverrides) {
    if (config?.performance?.lazyLoadCharacters === undefined) {
        text = text.replace('  lazyLoadCharacters: false\n', '  lazyLoadCharacters: auto\n');
    }
    if (config?.performance?.requestCompression?.enabled === undefined) {
        text = text.replace(
            '  requestCompression:\n    enabled: false\n',
            '  requestCompression:\n    enabled: true\n',
        );
    }
    if (config?.nanogpt === undefined) {
        text += 'nanogpt:\n  useDirectApi: false\n';
    }
    return text;
}

export const ACCEPTED_DIFFERENCES: AcceptedDifference[] = [
    {
        reason: 'NanoGPT image generation forwards the provider error so the user knows what to change.',
        routes: /^POST \/api\/sd\/nanogpt\/generate$/,
        settle(reference, candidate) {
            const json = candidate.body?.json;
            const reason = JSON.stringify(json);
            if (
                reference.status !== 500 ||
                !reference.headers ||
                reference.body?.text !== 'Internal Server Error' ||
                !['{}', '{"error":{"message":"The mock has no answer for this request."}}'].includes(reason)
            )
                return;
            reference.body = { json };
            reference.headers['content-type'] = ['text/plain; charset=UTF-8'];
            reference.headers['content-length'] = [String(Buffer.byteLength(reason))];
        },
    },
    {
        reason: 'The browser opts in to a file revision so it can submit and safely retry partial saves.',
        routes: /^POST \/api\/chats\/(group\/)?(get|save)$/,
        settle(reference, candidate, request) {
            const key = 'x-chat-revision';
            if (request.headers[key] !== '1' || reference.headers?.[key] || candidate.status !== 200) return;
            expect(candidate.headers?.[key]).toEqual([expect.stringMatching(/^(new|[a-f0-9]{64})$/)]);
            delete candidate.headers?.[key];
        },
    },
    {
        reason: 'The old page and its login redirect to each other under /old.',
        routes: /^GET \/old(\/login)?$/,
        settle(reference) {
            const location = reference.headers?.location?.[0];
            if (reference.status !== 302 || !reference.headers || (location !== '/' && location !== '/login')) return;
            const target = location === '/' ? '/old' : '/old/login';
            const text = 'Found. Redirecting to ' + target;
            expect(reference.body?.text).toBe('Found. Redirecting to ' + location);
            reference.headers.location = [target];
            reference.headers['content-length'] = [String(Buffer.byteLength(text))];
            reference.body = { text };
        },
    },
    {
        reason: 'The app and login HTML now name a single immutable set of assets. A file date cannot detect a change to an imported module, so only the page ETag can yield 304.',
        routes: /^(GET|HEAD) \/(old(?:\/login)?|index\.html|login\.html)$/i,
        settle(reference: Description<unknown, string>, candidate, request) {
            const headers = reference.headers;
            const name = request.path.includes('/login') ? 'login.html' : 'index.html';
            const tag = candidate.headers?.etag?.[0] ?? '';
            const version = /^W\/"([a-f0-9]{24})-/.exec(tag)?.[1];
            if (!headers || !version || ![200, 304].includes(candidate.status ?? 0)) return;
            headers.etag = [`W/"${version}-${name}"`];
            headers['cache-control'] = ['no-cache'];
            delete headers['last-modified'];
            delete headers['accept-ranges'];
            if (reference.status !== 200) return;
            const template =
                reference.body.text ?? readFileSync(new URL('../../public/' + name, import.meta.url), 'utf8');
            const html = template.replaceAll('__APP__/', '/_app/' + version + '/');
            if (reference.body.text) reference.body.text = html;
            if (headers['content-length']) headers['content-length'] = [String(Buffer.byteLength(html))];
        },
    },
    {
        reason: 'A protected account now refuses a missing password just like a wrong one, instead of throwing.',
        routes: /^POST \/api\/users\/login$/,
        settle(reference, candidate, request) {
            const body = request.body?.toString();
            if (
                request.headers['content-type'] !== 'application/json' ||
                (body !== '{"handle":"ann"}' && body !== '{"handle":"ann","password":null}') ||
                reference.status !== 500 ||
                reference.statusText !== 'Internal Server Error' ||
                !isDeepStrictEqual(reference.body, { text: 'Internal Server Error' }) ||
                !reference.headers ||
                !isDeepStrictEqual(reference.headers['content-type'], ['text/plain; charset=utf-8']) ||
                !isDeepStrictEqual(reference.headers['content-length'], ['21']) ||
                candidate.status !== 403
            ) {
                return;
            }
            const json = { error: 'Incorrect credentials' };
            reference.status = 403;
            reference.statusText = 'Forbidden';
            reference.body = { json };
            reference.headers['content-type'] = ['application/json; charset=utf-8'];
            reference.headers['content-length'] = [String(Buffer.byteLength(JSON.stringify(json)))];
        },
    },
    {
        reason: 'Ping now refuses the test body one byte over the default limit even when gzip makes it fit on the wire.',
        routes: /^POST \/api\/ping$/,
        settle(reference, candidate, request) {
            if (
                !reference.headers ||
                reference.status !== 204 ||
                candidate.status !== 413 ||
                request.headers['content-encoding'] !== 'gzip' ||
                !request.body ||
                gunzipSync(request.body).length !== 8 * 1024 * 1024 + 1
            ) {
                return;
            }
            reference.status = 413;
            reference.statusText = 'Payload Too Large';
            const text = 'Request body exceeds the 8 MiB limit.';
            reference.body = { text };
            delete reference.headers.etag;
            reference.headers.vary = ['Origin, Accept-Encoding'];
            reference.headers['content-length'] = [String(Buffer.byteLength(text))];
            reference.headers['content-type'] = ['text/plain; charset=UTF-8'];
        },
    },
    {
        reason: 'Settings does not accept files. The unexpected and duplicate file probes used to hit a Multer error page.',
        routes: /^POST \/api\/settings\/get$/,
        settle(reference, candidate, request) {
            if (
                !reference.headers ||
                reference.status !== 500 ||
                candidate.status !== 400 ||
                !request.headers['content-type']?.startsWith('multipart/form-data;') ||
                !request.body?.includes('filename="a.png"')
            ) {
                return;
            }
            reference.status = 400;
            reference.statusText = 'Bad Request';
            const text = 'This route does not accept files.';
            reference.body = { text };
            delete reference.headers['content-security-policy'];
            reference.headers['content-length'] = [String(Buffer.byteLength(text))];
            reference.headers['content-type'] = ['text/plain; charset=UTF-8'];
        },
    },
    {
        reason: 'New configurations enable compressed saves by default.',
        routes: /^POST \/api\/settings\/get\/?$/i,
        settle(reference: Settings, candidate: Settings) {
            const settings = reference.body?.json;
            if (
                settings?.request_compression?.enabled !== false ||
                candidate.body?.json?.request_compression?.enabled !== true
            )
                return;
            const before = Buffer.byteLength(JSON.stringify(settings));
            settings.request_compression.enabled = true;
            adjustJsonLength(reference, before);
        },
    },
    {
        reason: 'The user removed MovingUI. Settings no longer include the list of layouts.',
        routes: /^POST \/api\/settings\/get\/?$/i,
        settle(reference: Settings) {
            const settings = reference.body?.json;
            if (!settings || !isDeepStrictEqual(settings.movingUIPresets, [])) return;
            const before = Buffer.byteLength(JSON.stringify(settings));
            delete settings.movingUIPresets;
            adjustJsonLength(reference, before);
        },
    },
    {
        reason: 'The user removed the built-in Translate and Assets extensions.',
        routes: /^GET \/api\/extensions\/discover\/?$/i,
        settle(reference) {
            const list = reference.body?.json;
            if (!Array.isArray(list)) return;
            const before = Buffer.byteLength(JSON.stringify(list));
            for (const name of ['translate', 'assets']) {
                const index = list.findIndex((entry) => isDeepStrictEqual(entry, { name, type: 'system' }));
                if (index >= 0) list.splice(index, 1);
            }
            adjustJsonLength(reference, before);
        },
    },
    {
        reason: 'Retired translation, search, image and voice providers no longer have secret keys.',
        routes: /^POST \/api\/secrets\/read$/i,
        settle(reference: Description<Record<string, unknown>>) {
            const state = reference.body?.json;
            if (!state) return;
            const before = Buffer.byteLength(JSON.stringify(state));
            for (const key of [
                'deepl',
                'libre',
                'libre_url',
                'lingva_url',
                'oneringtranslator_url',
                'deeplx_url',
                'api_key_serpapi',
                'api_key_serper',
                'api_key_tavily',
            ]) {
                delete state[key];
            }
            for (const key of RETIRED_SECRET_KEYS) {
                if (state[key] === null) delete state[key];
            }
            adjustJsonLength(reference, before);
        },
    },
    {
        reason:
            'An answer that Hono writes has no ETag. The user decided to drop it for the routes of the API. A ' +
            'thumbnail keeps the ETag of its file, and the refusal of one has none, like the refusals of the API.',
        routes: new RegExp(`^\\w+ (/api/+(${API_MOUNTS})|/thumbnail)(/|$)`, 'i'),
        settle(reference, candidate) {
            const ofReference = reference.headers?.etag;
            const ofBody =
                ofReference?.length === 1 &&
                (ofReference[0] === '<hash of the body>' || BODY_ETAG.test(ofReference[0]));
            if (ofBody && !candidate.headers?.etag) {
                delete reference.headers?.etag;
            }
        },
    },
    {
        reason:
            'It follows from the ETag that is gone: a visitor who asks for an answer only if it changed, with ' +
            '`If-None-Match`, gets the whole answer, where Express answered 304 with no body.',
        routes: new RegExp(`^(GET|HEAD) /api/+(${API_MOUNTS})(/|$)`, 'i'),
        settle(reference, candidate) {
            if (reference.status === 304 && candidate.status === 200) {
                takeCandidate(reference, candidate);
            }
        },
    },
    {
        reason:
            'A router that was mounted in another is gone: its routes are routes of the outer one. A doubled ' +
            'slash where it was mounted reached its routes, and reaches no route now. Only a mistake writes one.',
        routes: /^\w+ \/api\/speech\/elevenlabs\/\//i,
        settle(reference, candidate) {
            if (candidate.status === 404) {
                takeCandidate(reference, candidate);
            }
        },
    },
    {
        reason:
            'The answer to HEAD has no length. Hono answers HEAD with the headers of the GET route and no body, ' +
            'and `@hono/node-server` gives a length to a body only. The user decided to use it as it is. A ' +
            'thumbnail is sent from disk and keeps its length: only the refusal of one has none.',
        routes: new RegExp(`^HEAD (/api/+(${API_MOUNTS})|/thumbnail)(/|$)`, 'i'),
        settle(reference, candidate, request) {
            const isSentThumbnail = /^\/thumbnail/i.test(request.path) && (candidate.status ?? 0) < 400;
            if (!isSentThumbnail && !candidate.headers?.['content-length']) {
                delete reference.headers?.['content-length'];
            }
        },
    },
    {
        reason:
            '`@hono/node-server` refuses a request whose `Host` header is no host, with 400 and no body, before ' +
            'a route runs. Express answered it. No browser sends one; the refusal is a security fix of the ' +
            'adapter, and the user decided to use it as it is.',
        routes: /^\w+ \//,
        settle(reference, candidate, request) {
            // A character that no host has: a space, a slash, a letter outside ASCII.
            if (/[^a-z0-9.:[\]-]/i.test(request.headers.host ?? '') && isRefusal(candidate)) {
                takeCandidate(reference, candidate);
            }
        },
    },
    {
        reason:
            '`@hono/node-server` refuses a path with a backslash, or with a segment that is `.` or `..` written ' +
            'with %2e, with 400 and no body. This applies before routing, including to public and user files.',
        routes: /^\w+ .*(\\|\/(%2e|\.%2e|%2e\.|%2e%2e)(\/|$))/i,
        settle(reference, candidate) {
            if (isRefusal(candidate)) {
                takeCandidate(reference, candidate);
            }
        },
    },
    {
        reason:
            'A world file that holds only a number, which the app never writes: `send` of Express took the ' +
            'number for the status of the answer, a use it calls deprecated. The number is now answered as ' +
            'JSON, as everything else such a file may hold.',
        routes: /^POST \/api\/worldinfo\/get$/i,
        settle(reference, candidate) {
            // Express answered the number as the status, with the name of the status as the body.
            const ofStatus =
                reference.status === candidate.body?.json &&
                reference.body?.text === STATUS_CODES[reference.status ?? 0];
            if (candidate.status === 200 && ofStatus) {
                takeCandidate(reference, candidate);
            }
        },
    },
    {
        reason:
            'A folder in the address of the list of pictures that cannot be decoded is refused by the route, which ' +
            'answers POST alone. Express refused it for every method, before it looked for a route.',
        routes: /^(?!POST )\w+ \/api\/images\/list\/[^/?]*%/i,
        settle(reference, candidate) {
            if (reference.status === 400 && candidate.status === 404) {
                takeCandidate(reference, candidate);
            }
        },
    },
    {
        reason:
            'The libraries of the browser code (`/lib.js`) say that they depend on the origin of the request, as ' +
            'well as on the encodings it accepts. With CORS on, each allowed origin gets its own answer, and the ' +
            'route of the reference replaced the `Vary: Origin` of CORS, so a shared cache could give one origin ' +
            'the answer of another. A fix of the fork: SillyTavern said both.',
        routes: /^(GET|HEAD) \/lib\.js$/i,
        settle(reference, candidate) {
            const before = JSON.stringify(reference.headers?.vary) === JSON.stringify(['Accept-Encoding']);
            const after = JSON.stringify(candidate.headers?.vary) === JSON.stringify(['Origin, Accept-Encoding']);
            if (before && after && reference.headers && candidate.headers) {
                reference.headers.vary = candidate.headers.vary;
            }
        },
    },
    {
        reason:
            'The list of the sprites escapes `%`, `#`, `?` and `\\` in the names of the folders and files of the ' +
            'addresses it gives, so that each leads to its file. The reference gave them as they are: a sprite named ' +
            '`joy #2` or `100%` did not load. A fix of the fork, also of SillyTavern.',
        routes: /^(GET|HEAD) \/api\/sprites\/get$/i,
        settle(reference: Description<{ path: string }[]>) {
            const sprites = reference.body?.json;
            if (!Array.isArray(sprites)) return;

            // Only the paths change. Count bytes in the JSON, where a backslash itself takes two bytes.
            const before = Buffer.byteLength(JSON.stringify(sprites));
            for (const sprite of sprites) {
                const [, file = sprite.path, time = ''] = /^(.*?)(\?t=\d+)?$/.exec(sprite.path) ?? [];
                sprite.path = file.replace(/[%#?\\]/g, (character) => encodeURIComponent(character)) + time;
            }
            adjustJsonLength(reference, before);
        },
    },
];
