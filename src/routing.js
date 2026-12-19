/**
 * What a file of routes is made of while the server moves from Express to Hono: its router, what it reads of a
 * request, and what it answers.
 *
 * `@hono/node-server` makes the request of Hono and writes the answer. A route does not read the body or the
 * address from that request: Express has read them before the route runs, when it checked the visitor and parsed
 * the body. So a route asks the functions below, and only they know where Express left what it made. The answers
 * have the bodies and the types that Express gave them, because the pages and the scripts of users read them.
 */
import { STATUS_CODES } from 'node:http';

import { getRequestListener } from '@hono/node-server';
import { RESPONSE_ALREADY_SENT } from '@hono/node-server/utils/response';
import { Hono } from 'hono';

/**
 * @typedef {object} Bindings What a route gets of the server
 * @property {import('express').Request} incoming The request of Node, as Express left it
 * @property {import('express').Response} outgoing The answer of Node, for what sets a header on it or writes
 * the answer as it comes. A route that writes it returns `RESPONSE_ALREADY_SENT` of `@hono/node-server`.
 * @property {import('express').NextFunction} next Hands the request back to Express
 * @typedef {import('hono').Context<{ Bindings: Bindings }>} Context
 * @typedef {import('hono').MiddlewareHandler<{ Bindings: Bindings }>} Middleware
 * @typedef {Hono<{ Bindings: Bindings }>} Router
 */

/**
 * @param {string[]} [nestedMounts] Prefixes where Express used to mount a second router
 * @returns {Router} A router for the routes of one file. Its paths are written in lower case.
 */
export function createRouter(nestedMounts = []) {
    /** @type {Router} */
    const router = new Hono({
        // The path a route is matched on, as Express matched it: no letter case, one slash at the end or none,
        // and an escape such as %65 is not the letter it stands for. Two slashes at the end stay, and match no
        // route: without one of them they would be the root.
        getPath(_request, options) {
            let path = options?.env?.incoming.path.toLowerCase() ?? '/';
            // Express could consume one trailing slash with the mount, leaving the next for the route.
            const mount = nestedMounts.find((prefix) => path.startsWith(prefix + '//'));
            if (mount) {
                path = mount + path.slice(mount.length + 1);
            }
            return path.replace(/([^/])\/$/, '$1');
        },
    });
    router.notFound((c) => {
        // Express answers OPTIONS by itself for a path that has routes, with their methods. It is reached when
        // CORS is turned off: the CORS middleware answers every OPTIONS request before.
        const methods = c.req.method === 'OPTIONS' && allowedMethods(router, c.req.path);
        if (methods) {
            return c.body(methods, 200, { Allow: methods, 'Content-Type': 'text/html; charset=utf-8' });
        }
        // Express goes on to what is mounted next, which ends with its page for an address nobody answers.
        c.env.next();
        return RESPONSE_ALREADY_SENT;
    });
    // Express writes the answer to a failure.
    router.onError((error, c) => {
        c.env.next(error);
        return RESPONSE_ALREADY_SENT;
    });
    return router;
}

/**
 * @param {Router} router
 * @param {string} path Path of a request
 * @returns {string} The methods of the routes that have this path, as Express lists them: `GET,HEAD,POST`
 */
function allowedMethods(router, path) {
    const methods = new Set();
    for (const { method } of router.routes) {
        // Middleware of the router matches every method: it is no route.
        if (
            method !== 'ALL' &&
            router.router.match(method, path)[0].some((matched) => matched[0][1].method === method)
        ) {
            methods.add(method);
            method === 'GET' && methods.add('HEAD');
        }
    }
    return [...methods].join(',');
}

/**
 * @param {Router} router A router made by `createRouter`
 * @returns {import('express').RequestHandler & { router: Router }} What Express mounts in place of a router of
 * its own. `router` is read by the list of routes, `tests/contract/print-routes.js`.
 */
export function mount(router) {
    /** @type {import('express').RequestHandler} */
    const bridge = (request, response, next) => {
        const answer = getRequestListener(
            (webRequest) => router.fetch(webRequest, { incoming: request, outgoing: response, next }),
            {
                // The host of a request that names none, as HTTP/1.0 allows.
                hostname: 'localhost',
                // `Request` and `Response` stay the ones of Node for the rest of the server.
                overrideGlobalObjects: false,
                // Express and Node keep the body of the request: the adapter would close a connection whose
                // body it finds unread.
                autoCleanupIncoming: false,
            },
        );
        void answer(request, response);
    };
    return Object.assign(bridge, { router });
}

/**
 * @param {Context} c
 * @returns {any} The body of the request: JSON or a form, parsed
 */
export function getBody(c) {
    return c.env.incoming.body;
}

/**
 * @param {Context} c
 * @returns {import('express').Request['user']} The user who asks, and the folders of their data
 */
export function getUser(c) {
    return c.env.incoming.user;
}

/**
 * @param {Context} c
 * @returns {import('express').Request['query']} What the address holds after its question mark, parsed
 */
export function getQuery(c) {
    return c.env.incoming.query;
}

/**
 * @param {Context} c
 * @returns {Express.Multer.File | undefined} The file sent in the field `avatar` of a form, which is the only
 * field a file may come in. It is in the folder of uploads, and the route removes it.
 */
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
 * Sends a file for the visitor to save, as Express does: under its name, with its ETag, and whole or the part that
 * was asked for.
 * @param {Context} c
 * @param {string} filePath Path of the file
 * @returns {Response} What the route returns
 */
export function sendDownload(c, filePath) {
    c.env.outgoing.download(filePath);
    return RESPONSE_ALREADY_SENT;
}

/**
 * Sends a file as Express does: with the type its name gives it, its ETag and the time it last changed, and whole
 * or the part that was asked for. It fails, as `sendFile` of Express, on a path that is empty or not absolute.
 * @param {Context} c
 * @param {string} filePath Path of the file: absolute, or under the `root` of the options
 * @param {{ root?: string, dotfiles?: 'allow' | 'deny' | 'ignore' }} [options] Where the path starts, and whether
 * a name that starts with a dot is sent
 * @returns {Response} What the route returns
 */
export function sendFile(c, filePath, options = {}) {
    c.env.outgoing.sendFile(filePath, options);
    return RESPONSE_ALREADY_SENT;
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
