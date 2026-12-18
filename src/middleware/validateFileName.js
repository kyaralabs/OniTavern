import path from 'node:path';

import { sendStatus } from '../routing.js';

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
 * @param {import('express').Request} request
 * @param {string} fieldName Name of a field of the body
 * @returns {boolean} Whether the field holds what no name of a file may hold. It is then logged.
 */
function refuses(request, fieldName) {
    const { body } = request;
    if (
        body &&
        fieldName in body &&
        (typeof body[fieldName] === 'string' || hasToString(body[fieldName])) &&
        forbiddenRegExp.test(body[fieldName])
    ) {
        console.error('An error occurred while validating the request body', {
            handle: request.user.profile.handle,
            path: request.originalUrl,
            field: fieldName,
            value: body[fieldName],
        });
        return true;
    }
    return false;
}

/**
 * Gets a middleware function that validates the field in the request body.
 * @param {string} fieldName Field name
 * @returns {import('express').RequestHandler} Middleware function
 */
export function getFileNameValidationFunction(fieldName) {
    return function validateAvatarUrlMiddleware(req, res, next) {
        if (refuses(req, fieldName)) {
            return res.sendStatus(400);
        }

        next();
    };
}

/**
 * The same for a route that Hono answers.
 * @param {string} fieldName Field name
 * @returns {import('../routing.js').Middleware} Middleware function
 */
export function validateFileName(fieldName) {
    return async function validateAvatarUrlMiddleware(c, next) {
        if (refuses(c.env.incoming, fieldName)) {
            return sendStatus(c, 400);
        }

        await next();
    };
}

const avatarUrlValidationFunction = getFileNameValidationFunction('avatar_url');
export default avatarUrlValidationFunction;
