/**
 * Turns what a server answered into a value that can be compared with what the other server answered: the same
 * answer gives the same value on both, although their folders, ports, clocks and secrets differ.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import sharp from 'sharp';

import {
    chatRevision,
    completionFrame,
    completionRoute,
    readResponse,
    responses,
} from '../../../shared/contracts/responses.ts';
import EventSourceStream from '../../../shared/engine/sse-stream.ts';
import { normalizeVolatile } from '../../util/data-state.ts';
import type { Exchange, Failure } from './http.ts';

/** What differs between the two servers without being a difference of behaviour. */
interface SideFacts {
    dataRoot: string;
    serverDirectory: string;
    port: number;
    since: number;
    secrets?: string[];
}

type DescribedText = string | { length: number; sha256: string };
type DescribedBody<Json, Text> = ('' | Record<string, unknown>) & { json?: Json; text?: Text };

export interface ResponseDescription<Json = unknown, Text = DescribedText> {
    status?: number;
    statusText?: string;
    /** Values of each header, by its name in lower case. */
    headers: Record<string, string[]>;
    body: DescribedBody<Json, Text>;
    failed?: never;
    crashed?: boolean;
    left?: boolean;
}

export type Description<Json = unknown, Text = DescribedText> =
    | ResponseDescription<Json, Text>
    | (Failure & { crashed?: boolean });

export interface DescriptionOptions {
    candidate?: { method: string; path: string };
    /** Compare the content of generated pictures or archives whose bytes vary between runs. */
    describeBody?: (body: Buffer) => Record<string, unknown> | Promise<Record<string, unknown>>;
}

/** The ETag that `send` gives a file: its size, then the time it was changed. */
const FILE_ETAG = /^W\/"([0-9a-f]+)-[0-9a-f]{9,13}"$/;
/** The ETag that Express gives a body: its length, then a hash of it. */
const BODY_ETAG = /^W\/"[0-9a-f]+-[A-Za-z0-9+/]{27}"$/;

function sha256(data: Buffer) {
    return crypto.createHash('sha256').update(data).digest('hex').slice(0, 16);
}

/** The text with the server's own folders and address replaced by placeholders */
function maskSide(text: string, side: SideFacts) {
    for (const secret of side.secrets ?? []) {
        text = text.replaceAll(secret, '<secret>');
    }
    return text
        .replaceAll(side.dataRoot, '<dataRoot>')
        .replaceAll(side.serverDirectory, '<serverDirectory>')
        .replaceAll(`127.0.0.1:${side.port}`, '<host>')
        .replaceAll(`localhost:${side.port}`, '<host>')
        .replaceAll(`[::1]:${side.port}`, '<host>');
}

/** Mask values that change between runs. */
function maskJson(value: unknown, side: SideFacts): unknown {
    const walk = (x: unknown): unknown => {
        if (typeof x === 'string') return maskSide(x, side);
        if (Array.isArray(x)) return x.map(walk);
        if (x && typeof x === 'object') {
            return Object.fromEntries(Object.entries(x).map(([key, value]) => [maskSide(key, side), walk(value)]));
        }
        return x;
    };
    return normalizeVolatile(walk(value), { since: side.since });
}

function decode(body: Buffer, encoding: string | undefined) {
    switch (encoding) {
        case 'br':
            return zlib.brotliDecompressSync(body);
        case 'gzip':
            return zlib.gunzipSync(body);
        case 'deflate':
            return zlib.inflateSync(body);
        default:
            return body;
    }
}

/** The cookie, with the parts that are random or a time replaced by placeholders */
function describeCookie(cookie: string, receivedAt: number) {
    const [pair, ...attributes] = cookie.split('; ');
    const [name, value] = [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)];
    let described = value;
    if (name.endsWith('.sig')) {
        described = value && '<signature>';
    } else if (name.startsWith('session-') && value) {
        // The session is JSON in base64. Its CSRF token is random, and `touch` is the time of the last request.
        const session = JSON.parse(Buffer.from(value, 'base64').toString('utf8'));
        if (typeof session.csrfToken === 'string') session.csrfToken = `<${session.csrfToken.length} characters>`;
        if (typeof session.touch === 'number') session.touch = '<time>';
        // The version of an account is a hash of its password and of the random salt of that password.
        if (typeof session.version === 'string') session.version = '<version>';
        described = JSON.stringify(session);
    }
    const describedAttributes = attributes.map((attribute) => {
        // Keep deletion dates intact. Round up the remaining lifetime because Expires omits milliseconds.
        const expires = /^expires=(.*)$/i.test(attribute) ? Date.parse(attribute.slice('expires='.length)) : NaN;
        return expires >= receivedAt ? `expires=<in ${Math.ceil((expires - receivedAt) / 1000)} s>` : attribute;
    });
    return [`${name}=${described}`, ...describedAttributes].join('; ');
}

/**
 * Describes a picture by what it shows, for a request whose answer the server makes with its image library, such
 * as a thumbnail: the bytes of such a picture change with the version of the library. A picture that the server
 * sends as it is stored is compared by its bytes, like any other file: give this as `describeBody` only where the
 * server encodes the picture.
 */
export async function describePicture(body: Buffer) {
    const image = sharp(body, { pages: -1 });
    const { format, width, height, pages = 1 } = await image.metadata();
    return { format, width, height, pages, pixels: sha256(await image.ensureAlpha().raw().toBuffer()) };
}

/** Length and hash cannot be compared when the description contains placeholders. */
async function describeBody(
    body: Buffer,
    type: string,
    side: SideFacts,
): Promise<{ body: ResponseDescription['body']; masked: boolean }> {
    if (body.length === 0) {
        return { body: '', masked: false };
    }
    const text = body.toString('utf8');
    const isText = Buffer.from(text, 'utf8').equals(body);
    if (isText && (type.includes('json') || /^[[{"]/.test(text))) {
        try {
            const json = JSON.parse(text);
            const masked = maskJson(json, side);
            return { body: { json: masked }, masked: JSON.stringify(masked) !== JSON.stringify(json) };
        } catch {
            // Not JSON after all
        }
    }
    if (isText) {
        const masked = normalizeVolatile(maskSide(text, side), { since: side.since });
        // A long text, such as a script, would make an unreadable report.
        const described =
            masked.length > 20_000 && !type.startsWith('text/html')
                ? { length: masked.length, sha256: sha256(Buffer.from(masked)) }
                : masked;
        return { body: { text: described }, masked: masked !== text };
    }
    return { body: { bytes: body.length, sha256: sha256(body) }, masked: false };
}

/** Describes what a server answered. */
export async function describeExchange(
    exchange: Exchange,
    side: SideFacts,
    options: DescriptionOptions = {},
): Promise<Description> {
    if (exchange.failed) {
        return { failed: exchange.failed };
    }

    assert.ok(exchange.headers);
    const headers: Record<string, string[]> = {};
    for (const [name, value] of exchange.headers) {
        (headers[name.toLowerCase()] ??= []).push(value);
    }

    // An answer without a body can still name the encoding its body would have.
    const decoded = exchange.body.length > 0 ? decode(exchange.body, headers['content-encoding']?.[0]) : exchange.body;
    const type = (headers['content-type']?.[0] ?? '').toLowerCase();
    if (options.candidate && !exchange.left) {
        const { method, path } = options.candidate;
        const route = method + ' ' + path.split('?')[0].toLowerCase().replace(/\/$/, '');
        if (route === 'POST /api/backends/chat-completions/status' && exchange.status === 600) {
            // Workers AI forwards the provider's error code even outside the range accepted by Response.
            assert.throws(() => new Response(null, { status: exchange.status }), RangeError);
        } else if (Object.hasOwn(responses, route)) {
            try {
                assert.ok(exchange.status !== undefined);
                if (headers['x-chat-revision'] || (route === 'POST /api/chats/patch' && exchange.status === 200)) {
                    chatRevision.parse(headers['x-chat-revision']?.[0]);
                }
                const response = new Response(decoded.length ? new Uint8Array(decoded) : null, {
                    status: exchange.status,
                    headers: exchange.headers,
                });
                // Streamed provider responses are piped through without a Content-Type header.
                if (
                    route === completionRoute &&
                    exchange.status === 200 &&
                    decoded.toString('utf8', 0, 5) === 'data:'
                ) {
                    assert.ok(response.body);
                    const frames = response.body.pipeThrough(new EventSourceStream());
                    for await (const event of frames) {
                        if (event.data !== '[DONE]') completionFrame.parse(JSON.parse(event.data));
                    }
                } else {
                    const answer = readResponse(route as keyof typeof responses, response);
                    // A partial backup, forwarded 304 or index rebuild redirect is not a complete answer.
                    if (
                        (route === 'POST /api/backups/chat/download' &&
                            (exchange.status === 206 || exchange.status === 304)) ||
                        (route === 'POST /api/backends/chat-completions/status' && exchange.status === 304) ||
                        (route.startsWith('POST /api/vector/') && exchange.status === 307)
                    )
                        await assert.rejects(answer);
                    else await answer;
                }
            } catch (cause) {
                throw new Error(`${route} returned an invalid HTTP ${exchange.status} response`, { cause });
            }
        }
    }
    const { body, masked } = options.describeBody
        ? { body: await options.describeBody(decoded), masked: true }
        : await describeBody(decoded, type, side);

    for (const [name, values] of Object.entries(headers)) {
        headers[name] = values.map((value) => {
            switch (name) {
                case 'date':
                case 'last-modified':
                    return '<date>';
                case 'x-response-time':
                    return value.replace(/^\d+\.\d{3}ms$/, '<time>');
                case 'set-cookie':
                    // Node caches Date and can still send the previous second. Both servers run on this
                    // machine, so use the client's clock when the headers arrived, before reading the body.
                    assert.ok(exchange.headersReceivedAt !== undefined);
                    return describeCookie(value, exchange.headersReceivedAt);
                case 'etag':
                    if (FILE_ETAG.test(value)) return value.replace(FILE_ETAG, 'W/"$1-<time>"');
                    return masked && BODY_ETAG.test(value) ? '<hash of the body>' : value;
                case 'content-length':
                    return masked ? '<length>' : value;
                default:
                    return maskSide(value, side);
            }
        });
    }

    const description = { status: exchange.status, statusText: exchange.statusText, headers, body };
    return exchange.left ? { ...description, left: true } : description;
}

/**
 * The server can set a cookie just before the second changes and the client can receive it just after.
 * Allow one second of difference in the remaining lifetimes.
 */
export function settleCookieLifetimes(reference: Description, candidate: Description) {
    const lifetime = /expires=<in (-?\d+) s>/;
    const [ofReference, ofCandidate] = [reference.headers?.['set-cookie'], candidate.headers?.['set-cookie']];
    ofCandidate?.forEach((cookie, i) => {
        const [mine, theirs] = [lifetime.exec(cookie), lifetime.exec(ofReference?.[i] ?? '')];
        if (mine && theirs && Math.abs(Number(mine[1]) - Number(theirs[1])) <= 1) {
            ofCandidate[i] = cookie.replace(lifetime, theirs[0]);
        }
    });
}
