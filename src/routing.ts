import { STATUS_CODES, type IncomingMessage, type RequestListener, type ServerResponse } from 'node:http';
import path from 'node:path';

import { getRequestListener, type HttpBindings } from '@hono/node-server';
import { RESPONSE_ALREADY_SENT } from '@hono/node-server/utils/response';
import contentDisposition from 'content-disposition';
import encodeUrl from 'encodeurl';
import escapeHtml from 'escape-html';
import etag from 'etag';
import finalhandler from 'finalhandler';
import fresh from 'fresh';
import { Hono, type Context as HonoContext, type MiddlewareHandler } from 'hono';
import type { StatusCode } from 'hono/utils/http-status';
import { HTTPException } from 'hono/http-exception';
import Negotiator from 'negotiator';
import parseUrl from 'parseurl';
import qs from 'qs';
import sendStream from 'send';
import vary from 'vary';

import type { Session } from './session.ts';
import type { User, UserDirectoryList } from './users.ts';

export type Visitor = { profile: User; directories: UserDirectoryList };
export type Incoming = IncomingMessage & {
    body: unknown;
    file?: Express.Multer.File;
    user: Visitor;
    session: Session | null;
};
type Bindings = HttpBindings & { incoming: Incoming };
type Env = { Bindings: Bindings; Variables: { source?: string } };
export type Context = HonoContext<Env>;
export type Middleware = MiddlewareHandler<Env>;
export type Router = Hono<Env> & { mounts: Set<string> };

/**
 * Use the original spelling, including escapes, when reading a filename.
 */
export function requestPath(req: IncomingMessage) {
    return parseUrl(req)?.pathname ?? '/';
}

/**
 * Decode a path parameter once, after matching the route with its escapes intact.
 */
export function decodeParam(encoded: string) {
    try {
        return decodeURIComponent(encoded);
    } catch (cause) {
        throw new HTTPException(400, { cause, message: 'Invalid path parameter' });
    }
}

/**
 * @param nestedMounts Prefixes where a second router was mounted
 */
export function createRouter(nestedMounts: string[] = []): Router {
    const mounts = new Set(nestedMounts);
    const app = new Hono<Env>({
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
 */
export function mount(app: Router, prefix: string, router: Router) {
    // The public, private and administrator routers share a single /api/users boundary.
    app.mounts.add(prefix);
    for (const nested of router.mounts) app.mounts.add(prefix + nested);
    app.route(prefix, router);
    const methods = new Map<string, Set<string>>();
    for (const { method, path } of router.routes) {
        if (method === 'ALL') continue;
        const allowed = methods.get(path) ?? new Set<string>();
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
 */
export function listener(app: Router): RequestListener {
    const handle = getRequestListener((request, env) => app.fetch(request, env as Bindings), {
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

export type NodeHandler = (req: IncomingMessage, res: ServerResponse, next: (error?: unknown) => void) => void;

/**
 * Run a Node middleware on the adapter's streams. A preflight, a static file or a
 * disconnected client can finish the request without ever calling the callback.
 */
export function nodeMiddleware(handler: NodeHandler): Middleware {
    const middleware: Middleware = async (c, next) => {
        const { incoming, outgoing } = c.env;
        const handled = await new Promise<boolean>((resolve, reject) => {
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
 */
export function serverError(error: Error, c: Context) {
    const { incoming, outgoing } = c.env;
    // Parser errors can carry the entire request body as an extra property.
    console.error(error.stack || error.toString());
    if (!outgoing.writableEnded) finalhandler(incoming, outgoing, { env: 'production' })(error);
    return RESPONSE_ALREADY_SENT;
}

export function getUser(c: Context) {
    return c.env.incoming.user;
}

export function queryOf(request: IncomingMessage) {
    return qs.parse(parseUrl(request)?.search?.slice(1) ?? '', { allowPrototypes: true });
}

export function getQuery(c: Context) {
    return queryOf(c.env.incoming);
}

export function getUpload(c: Context) {
    return c.env.incoming.file;
}

const PLAIN_TEXT = 'text/plain; charset=utf-8';

/**
 * @param status A route can forward the status a provider sent
 */
function sendBody(c: Context, body: string | null | undefined, status: number, type?: string): Response {
    if (status === 204 || status === 304) {
        return c.body(null, status);
    }

    const headers: Record<string, string> = type ? { 'Content-Type': type } : {};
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

    return c.newResponse(body, status as StatusCode, headers);
}

/**
 * Express took a number passed to `send` for the status. An unknown status has no message, whereas
 * `sendStatus` would send its digits. Use `sendJson` to return a number as data.
 */
export function send(c: Context, value: unknown, status = c.env.outgoing.statusCode) {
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
 */
export function sendJson(c: Context, value: unknown, status = 200) {
    // A numeric send can set the type before Node rejects its status. The error reply keeps that type.
    const type = c.env.outgoing.getHeader('Content-Type') ?? 'application/json; charset=utf-8';
    return sendBody(c, JSON.stringify(value), status, String(type));
}

/**
 * Answers with a status and its name as text, as `sendStatus` of Express did. A 204 has no body.
 */
export function sendStatus(c: Context, status: number) {
    return sendBody(c, STATUS_CODES[status] ?? String(status), status, PLAIN_TEXT);
}

/**
 * Pages, status messages and the browser bundle keep their validators and HEAD
 * lengths. Ordinary API responses use send or sendJson above.
 */
export function page(c: Context, body: string | Buffer, type: string, status = 200, tag = etag(body, { weak: true })) {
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

export function statusPage(c: Context, status: number) {
    return page(c, STATUS_CODES[status] ?? String(status), PLAIN_TEXT, status);
}

export function redirect(c: Context, url: string, status: 302 | 307 = 302) {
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

type FileOptions = Pick<sendStream.SendOptions, 'root' | 'dotfiles'> & { download?: boolean };

/**
 * The send module handles ranges, conditional requests and content types. Its path
 * argument is a URL, while our callers pass a decoded filesystem path.
 */
export function sendFile(c: Context, filePath: string, { download, ...options }: FileOptions = {}): Promise<Response> {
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
