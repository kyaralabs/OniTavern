/**
 * What a file of routes is made of while the server moves from Express to Hono: its router, what it reads of a
 * request, and what it answers.
 *
 * A route does not read the request of Hono, which holds the method and the headers only. Express has read the
 * rest before the route runs: it has checked the visitor and parsed the body. So a route asks the functions
 * below, and only they know where Express left what it made. The answers are written as Express wrote them, byte
 * for byte, because the pages and the scripts of users read them.
 */
import { STATUS_CODES } from 'node:http';

import { Hono } from 'hono';

/**
 * @typedef {object} Bindings What a route gets of the server
 * @property {import('express').Request} incoming The request of Node, as Express left it
 * @property {import('express').Response} outgoing The answer of Node, for what sets a header on it or writes
 * the answer as it comes
 * @property {import('express').NextFunction} next Hands the request back to Express
 * @property {boolean} answered Whether nothing is left to write: the request was handed back, or the route
 * writes the answer on `outgoing` by itself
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
        // and an escape such as %65 is not the letter it stands for.
        getPath(_request, options) {
            const path = options?.env?.incoming.path.toLowerCase() ?? '/';
            return path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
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
        return c.body(null);
    });
    // Express writes the answer to a failure.
    router.onError((error, c) => {
        c.env.next(error);
        return c.body(null);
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
 * @param {import('express').Request} request
 * @returns {Request} The method and the headers of a request, for Hono
 */
function toWebRequest(request) {
    const headers = new Headers();
    for (let i = 0; i < request.rawHeaders.length; i += 2) {
        headers.append(request.rawHeaders[i], request.rawHeaders[i + 1]);
    }
    // A HEAD request gets the answer of the GET route. TRACE is the one method of Node that `Request` refuses: it
    // gets a name that no route has, so that the middleware of a router still sees it, as in Express.
    const method = request.method === 'HEAD' ? 'GET' : request.method === 'TRACE' ? 'X-TRACE' : request.method;
    return new Request('http://localhost', { method, headers });
}

/**
 * @param {Router} router A router made by `createRouter`
 * @returns {import('express').RequestHandler & { router: Router }} What Express mounts in place of a router of
 * its own. `router` is read by the list of routes, `tests/contract/print-routes.js`.
 */
export function mount(router) {
    /**
     * @param {import('express').Request} request
     * @param {import('express').Response} response
     * @param {import('express').NextFunction} next
     * @returns {Promise<void>}
     */
    const bridge = async (request, response, next) => {
        /** @type {Bindings} */
        const env = {
            incoming: request,
            outgoing: response,
            answered: false,
            next(error) {
                env.answered = true;
                next(error);
            },
        };
        const answer = await router.fetch(toWebRequest(request), env);
        if (env.answered) {
            return;
        }

        const body = answer.body ? Buffer.from(await answer.arrayBuffer()) : undefined;
        answer.headers.forEach((value, name) => response.setHeader(name, value));
        if (body) {
            // Without it, the answer would be sent in chunks.
            response.setHeader('Content-Length', body.length);
        }
        response.statusCode = answer.status;
        // Node leaves the body out of the answer to HEAD, which keeps the headers of the body, its length too.
        response.end(body);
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
 * Answers as `send` of Express did for a text, which it sent as a page, and for an object or a list, which it
 * sent as JSON.
 * @param {Context} c
 * @param {string | object} value
 * @param {import('hono/utils/http-status').ContentfulStatusCode} [status]
 * @returns {Response}
 */
export function send(c, value, status = 200) {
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
 * For a route that writes its answer on `outgoing` by itself, as it comes from a provider.
 * @param {Context} c
 * @returns {Response} What the route returns then
 */
export function answersItself(c) {
    c.env.answered = true;
    return c.body(null);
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
    return answersItself(c);
}

/**
 * Answers with a status and its name as text, as `sendStatus` of Express did.
 * @param {Context} c
 * @param {import('hono/utils/http-status').ContentfulStatusCode} status
 * @returns {Response}
 */
export function sendStatus(c, status) {
    return c.body(STATUS_CODES[status] ?? String(status), status, { 'Content-Type': 'text/plain; charset=utf-8' });
}
