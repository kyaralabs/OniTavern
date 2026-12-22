/**
 * Turns what a server answered into a value that can be compared with what the other server answered: the same
 * answer gives the same value on both, although their folders, ports, clocks and secrets differ.
 */
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import sharp from 'sharp';

import { readResponse, responses } from '../../../shared/contracts/responses.ts';
import { normalizeVolatile } from '../../util/data-state.js';

/**
 * @typedef {object} SideFacts What differs between the two servers without being a difference of behaviour
 * @property {string} dataRoot Data folder of the server
 * @property {string} serverDirectory Checkout the server runs from
 * @property {number} port Port the server listens on
 * @property {number} since When the server was started, in milliseconds since the epoch
 * @property {string[]} [secrets] Random values the server gave the visitor, such as its CSRF token
 */

/**
 * @typedef {object} Description
 * @property {number} [status] Status code
 * @property {string} [statusText] Status text
 * @property {Record<string, string[]>} [headers] Values of each header, by its name in lower case
 * @property {any} [body] What the body holds
 * @property {string} [failed] Error code, when no complete answer came
 * @property {boolean} [crashed] Whether the server stopped while it handled the request
 * @property {boolean} [left] Whether the test closed the connection before the end of the answer
 */

/** The ETag that `send` gives a file: its size, then the time it was changed. */
const FILE_ETAG = /^W\/"([0-9a-f]+)-[0-9a-f]{9,13}"$/;
/** The ETag that Express gives a body: its length, then a hash of it. */
const BODY_ETAG = /^W\/"[0-9a-f]+-[A-Za-z0-9+/]{27}"$/;

/**
 * @param {Buffer} data Data to hash
 * @returns {string} Short hex digest
 */
function sha256(data) {
    return crypto.createHash('sha256').update(data).digest('hex').slice(0, 16);
}

/**
 * @param {string} text Text a server sent
 * @param {SideFacts} side The server
 * @returns {string} The text with the server's own folders and address replaced by placeholders
 */
function maskSide(text, side) {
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

/**
 * @param {any} value Parsed JSON
 * @param {SideFacts} side The server that sent it
 * @returns {any} The value with what changes on every run replaced by placeholders
 */
function maskJson(value, side) {
    /** @type {(x: any) => any} */
    const walk = (x) => {
        if (typeof x === 'string') return maskSide(x, side);
        if (Array.isArray(x)) return x.map(walk);
        if (x && typeof x === 'object') {
            return Object.fromEntries(Object.entries(x).map(([key, value]) => [maskSide(key, side), walk(value)]));
        }
        return x;
    };
    return normalizeVolatile(walk(value), { since: side.since });
}

/**
 * @param {Buffer} body Body as sent
 * @param {string | undefined} encoding Its Content-Encoding
 * @returns {Buffer} The body, decompressed
 */
function decode(body, encoding) {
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

/**
 * @param {string} cookie Value of a Set-Cookie header
 * @param {number} receivedAt When the headers arrived, in milliseconds since the epoch
 * @returns {string} The cookie, with the parts that are random or a time replaced by placeholders
 */
function describeCookie(cookie, receivedAt) {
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
 * @param {Buffer} body A picture
 * @returns {Promise<object>} Its format, its size, and a hash of its pixels
 */
export async function describePicture(body) {
    const image = sharp(body, { pages: -1 });
    const { format, width, height, pages = 1 } = await image.metadata();
    return { format, width, height, pages, pixels: sha256(await image.ensureAlpha().raw().toBuffer()) };
}

/**
 * @param {Buffer} body Decompressed body
 * @param {string} type Content-Type, in lower case, or an empty string
 * @param {SideFacts} side The server that sent it
 * @returns {Promise<{ body: any, masked: boolean }>} What the body holds, and whether a part of it was replaced
 * by a placeholder, in which case its length and its hash say nothing
 */
async function describeBody(body, type, side) {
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

/**
 * Describes what a server answered.
 * @param {import('./http.js').Exchange} exchange What came back
 * @param {SideFacts} side The server
 * @param {object} [options]
 * @param {{method: string, path: string}} [options.candidate] Request sent to the server under test
 * @param {(body: Buffer) => any} [options.describeBody] Describes the body, for a kind of body that differs from
 * one run to the next in a way this module does not know, such as an archive or a picture the server encodes
 * @returns {Promise<Description>}
 */
export async function describeExchange(exchange, side, options = {}) {
    if (exchange.failed) {
        return { failed: exchange.failed };
    }

    /** @type {Record<string, string[]>} */
    const headers = {};
    for (const [name, value] of exchange.headers) {
        (headers[name.toLowerCase()] ??= []).push(value);
    }

    // An answer without a body can still name the encoding its body would have.
    const decoded = exchange.body.length > 0 ? decode(exchange.body, headers['content-encoding']?.[0]) : exchange.body;
    const type = (headers['content-type']?.[0] ?? '').toLowerCase();
    if (options.candidate && !exchange.left) {
        const { method, path } = options.candidate;
        const route = method + ' ' + path.split('?')[0].toLowerCase().replace(/\/$/, '');
        if (Object.hasOwn(responses, route)) {
            try {
                readResponse(/** @type {keyof typeof responses} */ (route), exchange.status, type, decoded.toString());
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
 * @param {Description} reference What the reference answered
 * @param {Description} candidate What the candidate answered, which is changed
 */
export function settleCookieLifetimes(reference, candidate) {
    const lifetime = /expires=<in (-?\d+) s>/;
    const [ofReference, ofCandidate] = [reference.headers?.['set-cookie'], candidate.headers?.['set-cookie']];
    ofCandidate?.forEach((cookie, i) => {
        const [mine, theirs] = [lifetime.exec(cookie), lifetime.exec(ofReference?.[i] ?? '')];
        if (mine && theirs && Math.abs(Number(mine[1]) - Number(theirs[1])) <= 1) {
            ofCandidate[i] = cookie.replace(lifetime, theirs[0]);
        }
    });
}
