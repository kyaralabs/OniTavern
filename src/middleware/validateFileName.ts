import path from 'node:path';

import { type Middleware, getUser, sendStatus } from '../routing.ts';

export const forbiddenRegExp = path.sep === '/' ? /[/\x00]/ : /[/\x00\\]/;

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null;
}

/** Checks a filename field before the route reads it. */
export function validateFileName(fieldName: string): Middleware {
    return async function validateAvatarUrlMiddleware(c, next) {
        const { body } = c.env.incoming;
        const value = isObject(body) ? body[fieldName] : undefined;
        if (typeof value?.toString === 'function' && forbiddenRegExp.test(String(value))) {
            console.error('An error occurred while validating the request body', {
                handle: getUser(c).profile.handle,
                path: c.env.incoming.url,
                field: fieldName,
                value,
            });
            return sendStatus(c, 400);
        }

        await next();
    };
}
