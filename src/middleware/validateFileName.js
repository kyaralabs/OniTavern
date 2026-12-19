import path from 'node:path';

import { getBody, getUser, sendStatus } from '../routing.js';

export const forbiddenRegExp = path.sep === '/' ? /[/\x00]/ : /[/\x00\\]/;

/**
 * Checks if an object has a toString method.
 * @param {object} o Object to check
 * @returns {boolean} True if the object has a toString method, false otherwise
 */
function hasToString(o) {
    return o != null && typeof o.toString === 'function';
}

/**
 * Checks a filename field before the route reads it.
 * @param {string} fieldName Field name
 * @returns {import('../routing.js').Middleware} Middleware function
 */
export function validateFileName(fieldName) {
    return async function validateAvatarUrlMiddleware(c, next) {
        const body = getBody(c);
        if (
            body &&
            fieldName in body &&
            (typeof body[fieldName] === 'string' || hasToString(body[fieldName])) &&
            forbiddenRegExp.test(body[fieldName])
        ) {
            console.error('An error occurred while validating the request body', {
                handle: getUser(c).profile.handle,
                path: c.env.incoming.originalUrl,
                field: fieldName,
                value: body[fieldName],
            });
            return sendStatus(c, 400);
        }

        await next();
    };
}
