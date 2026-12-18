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
 * @property {import('express').NextFunction} next Hands the request back to Express
 * @typedef {import('hono').Context<{ Bindings: Bindings }>} Context
 * @typedef {Hono<{ Bindings: Bindings }>} Router
 */

/** What a route returns when nothing is left to write: it wrote the answer, or it handed the request back. */
const ANSWERED = new Response(null, { headers: { 'x-answered': '1' } });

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
    // Express goes on to what is mounted next, which ends with its page for an address nobody answers.
    router.notFound((c) => {
        c.env.next();
        return ANSWERED;
    });
    // Express writes the answer to a failure.
    router.onError((error, c) => {
        c.env.next(error);
        return ANSWERED;
    });
    return router;
}

/**
 * @param {import('express').Request} request
 * @returns {Request | undefined} The method and the headers of a request, for Hono. Nothing for a method that
 * `Request` refuses, such as TRACE.
 */
function toWebRequest(request) {
    const headers = new Headers();
    for (let i = 0; i < request.rawHeaders.length; i += 2) {
        headers.append(request.rawHeaders[i], request.rawHeaders[i + 1]);
    }
    try {
        return new Request('http://localhost', { method: request.method, headers });
    } catch {
        return undefined;
    }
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
        const webRequest = toWebRequest(request);
        if (!webRequest) {
            // No route has such a method.
            return next();
        }

        const answer = await router.fetch(webRequest, { incoming: request, next });
        if (answer.headers.has('x-answered')) {
            return;
        }

        const body = answer.body ? Buffer.from(await answer.arrayBuffer()) : undefined;
        for (const [name, value] of answer.headers) {
            // The cookies of a route join the ones that Express set, and each one is a header of its own.
            name === 'set-cookie' ? response.appendHeader(name, value) : response.setHeader(name, value);
        }
        if (body) {
            // Without it, the answer would be sent in chunks.
            response.setHeader('Content-Length', body.length);
        }
        response.statusCode = answer.status;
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
 * Answers with a status and its name as text, as `sendStatus` of Express did.
 * @param {Context} c
 * @param {import('hono/utils/http-status').ContentfulStatusCode} status
 * @returns {Response}
 */
export function sendStatus(c, status) {
    return c.body(STATUS_CODES[status] ?? String(status), status, { 'Content-Type': 'text/plain; charset=utf-8' });
}
