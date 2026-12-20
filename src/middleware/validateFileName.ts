import path from 'node:path';

import { type Middleware, getBody, getUser, sendStatus } from '../routing.js';

export const forbiddenRegExp = path.sep === '/' ? /[/\x00]/ : /[/\x00\\]/;

function hasToString(o: unknown): boolean {
    return o != null && typeof o.toString === 'function';
}

/** Checks a filename field before the route reads it. */
export function validateFileName(fieldName: string): Middleware {
    return async function validateAvatarUrlMiddleware(c, next) {
        const body: Record<string, unknown> = getBody(c);
        if (
            body &&
            fieldName in body &&
            (typeof body[fieldName] === 'string' || hasToString(body[fieldName])) &&
            forbiddenRegExp.test(String(body[fieldName]))
        ) {
            console.error('An error occurred while validating the request body', {
                handle: getUser(c).profile.handle,
                path: c.env.incoming.url,
                field: fieldName,
                value: body[fieldName],
            });
            return sendStatus(c, 400);
        }

        await next();
    };
}
