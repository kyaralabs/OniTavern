import { STATUS_CODES } from 'node:http';
import path from 'node:path';

import { getRequestListener } from '@hono/node-server';
import { RESPONSE_ALREADY_SENT } from '@hono/node-server/utils/response';
import contentDisposition from 'content-disposition';
import encodeUrl from 'encodeurl';
import escapeHtml from 'escape-html';
import etag from 'etag';
import finalhandler from 'finalhandler';
import fresh from 'fresh';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import Negotiator from 'negotiator';
import parseUrl from 'parseurl';
import qs from 'qs';
import sendStream from 'send';
import vary from 'vary';

/**
 * @typedef {{profile: import('./users.ts').User, directories: import('./users.ts').UserDirectoryList}} Visitor
 * @typedef {import('node:http').IncomingMessage & {
 *   body: any, file?: Express.Multer.File, user: Visitor, session: import('./session.ts').Session | null
 * }} Incoming
 * @typedef {{incoming: Incoming, outgoing: import('node:http').ServerResponse}} Bindings
 * @typedef {{ Bindings: Bindings, Variables: { source?: string } }} Env
 * @typedef {import('hono').Context<Env>} Context
 * @typedef {import('hono').MiddlewareHandler<Env>} Middleware
 * @typedef {Hono<Env> & { mounts: Set<string> }} Router
 */

/**
 * Use the original spelling, including escapes, when reading a filename.
 * @param {import('node:http').IncomingMessage} req
 */
export function requestPath(req) {
    return parseUrl(req)?.pathname ?? '/';
}

/**
 * Decode a path parameter once, after matching the route with its escapes intact.
 * @param {string} encoded
 */
export function decodeParam(encoded) {
    try {
        return decodeURIComponent(encoded);
    } catch (cause) {
        throw new HTTPException(400, { cause, message: 'Invalid path parameter' });
    }
}

/**
 * @param {string[]} [nestedMounts] Prefixes where a second router was mounted
 * @returns {Router}
 */
export function createRouter(nestedMounts = []) {
    const mounts = new Set(nestedMounts);
    /** @type {Hono<Env>} */
    const app = new Hono({
        getPath(_request, options) {
            // Match paths case-insensitively without decoding escapes. A mount and the route
            // beneath it can each consume one slash. Only one trailing slash is optional.
            let name = (options?.env ? requestPath(options.env.incoming) : '/').toLowerCase();
            if (name.includes('//')) {
                for (const prefix of mounts) {
                    if (name.startsWith(prefix + '//')) {
                        name = prefix + name.slice(prefix.length + 1);
                    }
                }
            }
            return name.replace(/([^/])\/$/, '$1');
        },
    });
    return Object.assign(app, { mounts });
}

/**
 * Mount a router and answer OPTIONS in the same position as its handlers, including
 * the public account routes that must run before the login check when CORS is off.
 * @param {Router} app
 * @param {string} prefix
 * @param {Router} router
 */
export function mount(app, prefix, router) {
    // The public, private and administrator routers share a single /api/users boundary.
    app.mounts.add(prefix);
    for (const nested of router.mounts) app.mounts.add(prefix + nested);
    app.route(prefix, router);
    const methods = new Map();
    for (const { method, path } of router.routes) {
        if (method === 'ALL') continue;
        const allowed = methods.get(path) ?? new Set();
        allowed.add(method);
        if (method === 'GET') allowed.add('HEAD');
        methods.set(path, allowed);
    }
    for (const [path, allowed] of methods) {
        const allow = [...allowed].join(',');
        app.options(prefix + (path === '/' ? '' : path), (c) =>
            c.body(allow, 200, { Allow: allow, 'Content-Type': 'text/html; charset=utf-8' }),
        );
    }
}

/**
 * One listener for both HTTP and HTTPS. Node's parsers and upload streams own the
 * incoming body, including requests that fail the access checks before being read.
 * @param {Router} app
 * @returns {import('node:http').RequestListener}
 */
export function listener(app) {
    const handle = getRequestListener((request, env) => app.fetch(request, /** @type {Bindings} */ (env)), {
        hostname: 'localhost',
        overrideGlobalObjects: false,
        autoCleanupIncoming: false,
    });
    return (incoming, outgoing) => {
        // Server-wide OPTIONS has no URL path. Give the adapter a path so CORS can answer it.
        if (incoming.method === 'OPTIONS' && incoming.url === '*') incoming.url = '/';
        return handle(incoming, outgoing);
    };
}

/**
 * Run a Node middleware on the adapter's streams. A preflight, a static file or a
 * disconnected client can finish the request without ever calling the callback.
 * @param {(req: any, res: any, next: (error?: unknown) => void) => void} handler
 * @returns {Middleware}
 */
export function nodeMiddleware(handler) {
    /** @type {Middleware} */
    const middleware = async (c, next) => {
        const { incoming, outgoing } = c.env;
        const handled = await new Promise((resolve, reject) => {
            const finished = () => resolve(true);
            outgoing.once('close', finished);
            handler(incoming, outgoing, (error) => {
                outgoing.off('close', finished);
                if (error) reject(error);
                else resolve(false);
            });
        });
        if (handled) return RESPONSE_ALREADY_SENT;
        await next();
    };
    return Object.defineProperty(middleware, 'name', { value: handler.name });
}

/**
 * Use the production error page for parser errors and unhandled exceptions.
 * @param {Error} error
 * @param {Context} c
 */
export function serverError(error, c) {
    const { incoming, outgoing } = c.env;
    // Parser errors can carry the entire request body as an extra property.
    console.error(error.stack || error.toString());
    if (!outgoing.writableEnded) finalhandler(incoming, outgoing, { env: 'production' })(error);
    return RESPONSE_ALREADY_SENT;
}

/**
 * @param {Context} c
 * @returns {any} The body of the request, parsed as JSON or a form
 */
export function getBody(c) {
    return c.env.incoming.body;
}

/** @param {Context} c */
export function getUser(c) {
    return c.env.incoming.user;
}

/** @param {import('node:http').IncomingMessage} request */
export function queryOf(request) {
    return qs.parse(parseUrl(request)?.search?.slice(1) ?? '', { allowPrototypes: true });
}

/** @param {Context} c */
export function getQuery(c) {
    return queryOf(c.env.incoming);
}

/** @param {Context} c */
export function getUpload(c) {
    return c.env.incoming.file;
}

const PLAIN_TEXT = 'text/plain; charset=utf-8';

/**
 * @param {Context} c
 * @param {string | null | undefined} body
 * @param {number} status A route can forward the status a provider sent
 * @param {string} [type]
 * @returns {Response}
 */
function sendBody(c, body, status, type) {
    if (status === 204 || status === 304) {
        return c.body(null, status);
    }

    /** @type {Record<string, string>} */
    const headers = type ? { 'Content-Type': type } : {};
    if (body === null || status === 205) {
        headers['Content-Length'] = '0';
        body = null;
    }

    // Fetch accepts only 200–599. For a missing value, end without a write so compression also sees
    // that there is no body before it decides which headers to send.
    if (status < 200 || status > 599 || body === undefined) {
        // Let Node reject an invalid status. Provider error handlers return its error code and message.
        const { outgoing } = c.env;
        outgoing.statusCode = status;
        if (typeof body === 'string') headers['Content-Length'] = String(Buffer.byteLength(body));
        for (const [name, value] of Object.entries(headers)) outgoing.setHeader(name, value);
        outgoing.end(body);
        return RESPONSE_ALREADY_SENT;
    }

    return c.newResponse(body, /** @type {import('hono/utils/http-status').StatusCode} */ (status), headers);
}

/**
 * Express took a number passed to `send` for the status. An unknown status has no message, whereas
 * `sendStatus` would send its digits. Use `sendJson` to return a number as data.
 * @param {Context} c
 * @param {unknown} value
 * @param {number} [status]
 * @returns {Response}
 */
export function send(c, value, status = c.env.outgoing.statusCode) {
    if (typeof value === 'number') {
        return sendBody(c, STATUS_CODES[value], value, PLAIN_TEXT);
    }
    if (value === null || value === undefined) {
        return sendBody(c, value, status);
    }
    return typeof value === 'string'
        ? sendBody(c, value, status, 'text/html; charset=utf-8')
        : sendJson(c, value, status);
}

/**
 * Answers with a value as JSON, as `json` of Express did.
 * @param {Context} c
 * @param {unknown} value
 * @param {number} [status]
 * @returns {Response}
 */
export function sendJson(c, value, status = 200) {
    // A numeric send can set the type before Node rejects its status. The error reply keeps that type.
    const type = c.env.outgoing.getHeader('Content-Type') ?? 'application/json; charset=utf-8';
    return sendBody(c, JSON.stringify(value), status, String(type));
}

/**
 * Answers with a status and its name as text, as `sendStatus` of Express did. A 204 has no body.
 * @param {Context} c
 * @param {number} status
 * @returns {Response}
 */
export function sendStatus(c, status) {
    return sendBody(c, STATUS_CODES[status] ?? String(status), status, PLAIN_TEXT);
}

/**
 * Pages, status messages and the browser bundle keep their validators and HEAD
 * lengths. Ordinary API responses use send or sendJson above.
 * @param {Context} c
 * @param {string | Buffer} body
 * @param {string} type
 * @param {number} [status]
 * @param {string} [tag]
 */
export function page(c, body, type, status = 200, tag = etag(body, { weak: true })) {
    const { incoming, outgoing } = c.env;
    outgoing.setHeader('ETag', tag);
    const read = incoming.method === 'GET' || incoming.method === 'HEAD';
    if (read && status === 200 && fresh(incoming.headers, { etag: tag })) {
        status = 304;
    }
    outgoing.statusCode = status;
    if (status === 304 || status === 204) {
        outgoing.end();
    } else {
        outgoing.setHeader('Content-Type', type);
        outgoing.setHeader('Content-Length', Buffer.byteLength(body));
        outgoing.end(incoming.method === 'HEAD' ? undefined : body);
    }
    return RESPONSE_ALREADY_SENT;
}

/**
 * @param {Context} c
 * @param {number} status
 */
export function statusPage(c, status) {
    return page(c, STATUS_CODES[status] ?? String(status), PLAIN_TEXT, status);
}

/**
 * @param {Context} c
 * @param {string} url
 * @param {302 | 307} [status]
 */
export function redirect(c, url, status = 302) {
    const { incoming, outgoing } = c.env;
    const address = encodeUrl(url);
    const type = new Negotiator(incoming).mediaType(['text/plain', 'text/html']);
    const message = STATUS_CODES[status] + '. Redirecting to ';
    const body = type === 'text/html' ? '<p>' + message + escapeHtml(address) + '</p>' : type ? message + address : '';
    vary(outgoing, 'Accept');
    outgoing.setHeader('Location', address);
    if (type) outgoing.setHeader('Content-Type', type + '; charset=utf-8');
    outgoing.setHeader('Content-Length', Buffer.byteLength(body));
    outgoing.statusCode = status;
    outgoing.end(incoming.method === 'HEAD' ? undefined : body);
    return RESPONSE_ALREADY_SENT;
}

/**
 * The send module handles ranges, conditional requests and content types. Its path
 * argument is a URL, while our callers pass a decoded filesystem path.
 * @param {Context} c
 * @param {string} filePath
 * @param {{ root?: string, dotfiles?: 'allow' | 'deny' | 'ignore', download?: boolean }} [options]
 * @returns {Promise<Response>}
 */
export function sendFile(c, filePath, { download, ...options } = {}) {
    if (!filePath || (!options.root && !path.isAbsolute(filePath))) throw new TypeError('Expected a file path');
    const { incoming, outgoing } = c.env;
    return new Promise((resolve) => {
        const file = sendStream(incoming, encodeURI(filePath), options);
        // A missing file or directory must not turn the error page into a download.
        if (download) file.on('headers', () => outgoing.setHeader('Content-Disposition', contentDisposition(filePath)));
        const done = () => resolve(RESPONSE_ALREADY_SENT);
        outgoing.once('close', done);
        file.on('directory', () => resolve(c.notFound()));
        file.on('error', (error) => resolve(serverError(error, c)));
        file.pipe(outgoing);
    });
}
