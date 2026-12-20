import { randomBytes, timingSafeEqual } from 'node:crypto';
import Cookies from 'cookies';
import type { Next } from 'hono';
import onHeaders from 'on-headers';

import { type Context, type Middleware, page } from './routing.ts';

export type Session = {
    csrfToken?: string | null;
    handle?: string | null;
    /** The account version when this session was signed in. */
    version?: string | null;
    /** The last time the browser extended this session. */
    touch?: number;
};

type SessionOptions = { name: string; secret: string; maxAge?: number };

/**
 * Keep cookie-session's two cookies. The cookies library verifies the signature
 * over the original Base64 value before we parse any of the session data.
 */
export function sessionMiddleware({ name, secret, maxAge }: SessionOptions): Middleware {
    if (!secret) throw new Error('A session secret is required');
    const options: Cookies.SetOption = { signed: true, httpOnly: true, sameSite: 'lax', overwrite: true, maxAge };
    return async function session(c, next) {
        const { incoming, outgoing } = c.env;
        const cookies = new Cookies(incoming, outgoing, { keys: [secret] });
        let current: Session | null | undefined;
        let original: string | undefined;

        // A public request that doesn't use a session needn't check or set cookies.
        Object.defineProperty(incoming, 'session', {
            get() {
                if (current !== undefined) return current;
                const value = cookies.get(name, { signed: true });
                if (value) {
                    try {
                        current = JSON.parse(Buffer.from(value, 'base64').toString('utf8'));
                        original = value;
                    } catch {
                        // An unreadable session starts empty.
                    }
                }
                return (current ??= {});
            },
            set(value: Session | null) {
                current = value;
            },
        });

        // A download or a stream can start writing before its handler returns.
        onHeaders(outgoing, () => {
            if (current === undefined) return;
            if (current === null) {
                cookies.set(name, '', options);
                return;
            }
            if (!original && !Object.keys(current).length) return;
            const value = Buffer.from(JSON.stringify(current)).toString('base64');
            if (value !== original) cookies.set(name, value, options);
        });
        await next();
    };
}

export function csrfToken(c: Context) {
    const session = c.env.incoming.session;
    if (!session) throw new Error('Missing session');
    const token = (session.csrfToken ??= randomBytes(32).toString('hex'));
    return page(c, JSON.stringify({ token }), 'application/json; charset=utf-8');
}

export async function csrfSynchronisedProtection(c: Context, next: Next) {
    const request = c.env.incoming;
    if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
        const token = request.session?.csrfToken;
        const provided = request.headers['x-csrf-token']?.toString();
        if (
            !token ||
            !provided ||
            Buffer.byteLength(token) !== Buffer.byteLength(provided) ||
            !timingSafeEqual(Buffer.from(token), Buffer.from(provided))
        ) {
            const error = new Error('Invalid CSRF token. Please refresh the page and try again.');
            error.stack = undefined;
            throw Object.assign(error, { status: 403, code: 'EBADCSRFTOKEN' });
        }
    }
    await next();
}
