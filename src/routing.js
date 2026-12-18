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
 * @returns {Router} A router for the routes of one file. Its paths are written in lower case.
 */
export function createRouter() {
    /** @type {Router} */
    const router = new Hono({
        // The path a route is matched on, as Express matched it: no letter case, one slash at the end or none,
        // and an escape such as %65 is not the letter it stands for. Two slashes at the end stay, and match no
        // route: without one of them they would be the root.
        getPath(_request, options) {
            const path = options?.env?.incoming.path.toLowerCase() ?? '/';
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

/**
 * Answers as `send` of Express did: a text as a page, an object or a list as JSON, and an empty body for `null`.
 * @param {Context} c
 * @param {string | object | null} value
 * @param {import('hono/utils/http-status').ContentfulStatusCode} [status]
 * @returns {Response}
 */
export function send(c, value, status = 200) {
    if (value === null) {
        return c.body(null, status, { 'Content-Length': '0' });
    }
    return typeof value === 'string'
        ? c.body(value, status, { 'Content-Type': 'text/html; charset=utf-8' })
        : sendJson(c, value, status);
}

/**
 * Answers with a value as JSON, as `json` of Express did.
 * @param {Context} c
 * @param {unknown} value
 * @param {import('hono/utils/http-status').ContentfulStatusCode} [status]
 * @returns {Response}
 */
export function sendJson(c, value, status = 200) {
    return c.body(JSON.stringify(value), status, { 'Content-Type': 'application/json; charset=utf-8' });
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
 * @param {import('hono/utils/http-status').ContentfulStatusCode | 204} status
 * @returns {Response}
 */
export function sendStatus(c, status) {
    if (status === 204) {
        return c.body(null, status);
    }
    return c.body(STATUS_CODES[status] ?? String(status), status, { 'Content-Type': 'text/plain; charset=utf-8' });
}
