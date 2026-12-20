import { matchedRoutes } from 'hono/route';
import type { z } from 'zod';
import type { Middleware } from '../routing.js';

type Input = { body?: z.ZodType; file?: z.ZodType };
type Routes = Record<string, Input>;

function warnOnce() {
    const seen = new Set<string>();
    return (message: string) => {
        if (seen.has(message)) return;
        seen.add(message);
        console.warn('Request schema mismatch: ' + message);
    };
}

// Hono matches HEAD with GET, and includes middleware registered after a
// terminating handler. Use the first matching endpoint, not the last middleware.
export function checkRequests(routes: Routes, report = warnOnce()): Middleware {
    return async function checkRequest(c, next) {
        const route = matchedRoutes(c).find(({ method, path }) => Object.hasOwn(routes, method + ' ' + path));
        if (route) {
            const key = route.method + ' ' + route.path;
            const { body, file } = c.env.incoming;
            const issues: string[] = [];
            function check(part: keyof Input, value: unknown) {
                const result = routes[key][part]?.safeParse(value);
                if (result && !result.success) {
                    for (const { path, code } of result.error.issues) {
                        issues.push([part, ...path].join('.') + ' ' + code);
                    }
                }
            }
            check('body', body);
            check('file', file);
            if (issues.length) report(key + ' ' + issues.join(', '));
        }
        await next();
    };
}
