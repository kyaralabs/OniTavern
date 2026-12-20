import { matchedRoutes } from 'hono/route';
import type { z } from 'zod';
import { getQuery, requestPath, type Middleware } from '../routing.js';

type Input = { body?: z.ZodType; file?: z.ZodType; query?: z.ZodType; params?: z.ZodType };
type Routes = Record<string, Input>;

// Hono's param() is scoped to the current middleware and our router lowercases
// the path for matching. Read the original spelling, as the handlers do.
function parameters(template: string, path: string) {
    const tail = template.slice(template.lastIndexOf('/') + 1);
    if (tail === '*') return { path: decodeURIComponent(path.slice(template.length - 1)) };
    const value = path
        .split('/')
        .filter(Boolean)
        .at(template.split('/').length - 2);
    return { [tail.slice(1).replace(/\?$/, '')]: value === undefined ? undefined : decodeURIComponent(value) };
}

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
export function checkRequests(
    routes: Routes,
    {
        report = warnOnce(),
        discardUpload,
    }: { report?: (message: string) => void; discardUpload?: (path: string) => void } = {},
): Middleware {
    return async function checkRequest(c, next) {
        const route = matchedRoutes(c).find(({ method, path }) => Object.hasOwn(routes, method + ' ' + path));
        if (route) {
            const key = route.method + ' ' + route.path;
            const { body, file } = c.env.incoming;
            const issues: string[] = [];
            const errors: string[] = [];
            function check(part: keyof Input, value: unknown) {
                if (errors.length >= 8) return;
                const result = routes[key][part]?.safeParse(value);
                if (result && !result.success) {
                    // Only schema paths and fixed issue descriptions can appear in either output.
                    // Zod messages may include the supplied value.
                    for (const issue of result.error.issues) {
                        const path = [part, ...issue.path].join('.');
                        const reason =
                            issue.code === 'invalid_type'
                                ? value === undefined || issue.expected === 'nonoptional'
                                    ? 'required'
                                    : 'expected ' + issue.expected
                                : issue.code === 'invalid_union'
                                  ? 'invalid type'
                                  : 'invalid value';
                        issues.push(path + ' ' + issue.code);
                        errors.push(path + ' (' + reason + ')');
                        if (errors.length >= 8) break;
                    }
                }
            }
            check('body', body);
            check('file', file);
            if (routes[key].query) check('query', getQuery(c));
            if (routes[key].params) {
                try {
                    check('params', parameters(route.path, requestPath(c.env.incoming)));
                } catch (error) {
                    if (!(error instanceof URIError)) throw error;
                    errors.push('params (invalid encoding)');
                    issues.push('params invalid_format');
                }
            }
            if (issues.length) {
                if (file) discardUpload?.(file.path);
                report(key + ' ' + issues.join(', '));
                return c.json({ error: 'Invalid request: ' + errors.join(', ') }, 400);
            }
        }
        await next();
    };
}
