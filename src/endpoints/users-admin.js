import { promises as fsPromises } from 'node:fs';

import storage from 'node-persist';
import lodash from 'lodash';
import { checkForNewContent, CONTENT_TYPES } from './content-manager.js';
import { inCharactersTurn } from './characters.js';
import {
    listUserAccounts,
    toKey,
    getUserAvatar,
    getAllUserHandles,
    getPasswordSalt,
    getPasswordHash,
    getUserDirectories,
    ensurePublicDirectoriesExist,
} from '../users.js';
import { createRouter, getBody, getUser, send, sendJson, sendStatus } from '../routing.js';
import { DEFAULT_USER } from '../constants.ts';
import { usersAdmin } from '../schemas/users-admin.ts';
import { checkRequests } from '../schemas/check.ts';

export const router = createRouter();
const checkAdminRequest = checkRequests(usersAdmin);

/** @type {import('../routing.js').Middleware} */
async function requireAdminMiddleware(c, next) {
    const user = getUser(c);
    if (!user) return sendStatus(c, 403);
    if (!user.profile.admin) {
        console.warn('Unauthorized access to admin endpoint:', c.env.incoming.url);
        return sendStatus(c, 403);
    }
    return checkAdminRequest(c, next);
}

/**
 * Slugifies a given text string.
 * - Converts to lowercase
 * - Trims whitespace
 * - Replaces spaces and special characters with hyphens
 * - Removes leading and trailing hyphens
 * - Uses lodash.deburr to remove diacritical marks
 * @param {string} text Text to slugify
 * @returns {string} Slugified text
 */
function slugify(text) {
    return lodash
        .deburr(
            String(text ?? '')
                .toLowerCase()
                .trim(),
        )
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
}

router.post('/get', requireAdminMiddleware, async (c) => {
    try {
        const users = await listUserAccounts();
        /** @type {import('../users.js').UserViewModel[]} */
        const viewModels = await Promise.all(
            users.map(async (user) => ({
                handle: user.handle,
                name: user.name,
                avatar: await getUserAvatar(user.handle),
                admin: user.admin,
                enabled: user.enabled,
                created: user.created,
                password: !!user.password,
            })),
        );
        return sendJson(c, viewModels);
    } catch (error) {
        console.error('User list failed:', error);
        return sendStatus(c, 500);
    }
});

/**
 * @param {import('../routing.js').Context} c
 * @param {'disable' | 'enable' | 'promote' | 'demote'} action
 * @param {'enabled' | 'admin'} field
 * @param {boolean} value
 */
async function setUserFlag(c, action, field, value) {
    const label = action[0].toUpperCase() + action.slice(1) + ' user failed: ';
    try {
        const { handle } = getBody(c);
        if (!handle) {
            console.warn(label + 'Missing required fields');
            return sendJson(c, { error: 'Missing required fields' }, 400);
        }
        if (!value && handle === getUser(c).profile.handle) {
            const error = 'Cannot ' + action + ' yourself';
            console.warn(label + error);
            return sendJson(c, { error }, 400);
        }

        /** @type {import('../users.js').User} */
        const user = await storage.getItem(toKey(handle));
        if (!user) {
            console.error(label + 'User not found');
            return sendJson(c, { error: 'User not found' }, 404);
        }

        user[field] = value;
        await storage.setItem(toKey(handle), user);
        return sendStatus(c, 204);
    } catch (error) {
        console.error('User ' + action + ' failed:', error);
        return sendStatus(c, 500);
    }
}

router.post('/disable', requireAdminMiddleware, (c) => setUserFlag(c, 'disable', 'enabled', false));
router.post('/enable', requireAdminMiddleware, (c) => setUserFlag(c, 'enable', 'enabled', true));
router.post('/promote', requireAdminMiddleware, (c) => setUserFlag(c, 'promote', 'admin', true));
router.post('/demote', requireAdminMiddleware, (c) => setUserFlag(c, 'demote', 'admin', false));

router.post('/create', requireAdminMiddleware, async (c) => {
    try {
        const body = getBody(c);
        if (!body.handle || !body.name) {
            console.warn('Create user failed: Missing required fields');
            return sendJson(c, { error: 'Missing required fields' }, 400);
        }

        const handle = slugify(body.handle);

        if (!handle) {
            console.warn('Create user failed: Invalid handle');
            return sendJson(c, { error: 'Invalid handle' }, 400);
        }

        // A handle is free once the purge of the account that had it is done, not while its folder is being removed.
        const directories = getUserDirectories(handle);
        return await inCharactersTurn(directories.root, async () => {
            const handles = await getAllUserHandles();
            if (handles.includes(handle)) {
                console.warn('Create user failed: User with that handle already exists');
                return sendJson(c, { error: 'User already exists' }, 409);
            }

            const salt = getPasswordSalt();
            const password = body.password ? getPasswordHash(body.password, salt) : '';

            const newUser = {
                handle,
                name: body.name,
                created: Date.now(),
                password,
                salt,
                admin: !!body.admin,
                enabled: true,
            };

            await storage.setItem(toKey(handle), newUser);

            // Create user directories
            console.info('Creating data directories for', newUser.handle);
            await ensurePublicDirectoriesExist();
            await checkForNewContent([directories], [CONTENT_TYPES.SETTINGS]);
            return sendJson(c, { handle: newUser.handle });
        });
    } catch (error) {
        console.error('User create failed:', error);
        return sendStatus(c, 500);
    }
});

router.post('/delete', requireAdminMiddleware, async (c) => {
    try {
        const body = getBody(c);
        const visitor = getUser(c);
        if (!body.handle) {
            console.warn('Delete user failed: Missing required fields');
            return sendJson(c, { error: 'Missing required fields' }, 400);
        }

        if (body.handle === visitor.profile.handle) {
            console.warn('Delete user failed: Cannot delete yourself');
            return sendJson(c, { error: 'Cannot delete yourself' }, 400);
        }

        if (body.handle === DEFAULT_USER.handle) {
            console.warn('Delete user failed: Cannot delete default user');
            return sendJson(
                c,
                { error: 'Sorry, but the default user cannot be deleted. It is required as a fallback.' },
                400,
            );
        }

        const user = await storage.getItem(toKey(body.handle));

        if (!user) {
            console.warn('Delete user failed: User not found');
            return sendJson(c, { error: 'User not found' }, 404);
        }

        // The account goes once the saves of its characters that are under way are done. One that ended later
        // would write into a folder that is being removed, or that a new account of that name has got.
        const directories = getUserDirectories(body.handle);
        await inCharactersTurn(directories.root, async () => {
            await storage.removeItem(toKey(body.handle));

            if (body.purge) {
                console.info('Deleting data directories for', body.handle);
                await fsPromises.rm(directories.root, { recursive: true, force: true });
            }
        });

        return sendStatus(c, 204);
    } catch (error) {
        console.error('User delete failed:', error);
        return sendStatus(c, 500);
    }
});

router.post('/slugify', requireAdminMiddleware, (c) => {
    try {
        const body = getBody(c);
        if (!body.text) {
            console.warn('Slugify failed: Missing required fields');
            return sendJson(c, { error: 'Missing required fields' }, 400);
        }

        const text = slugify(body.text);

        return send(c, text);
    } catch (error) {
        console.error('Slugify failed:', error);
        return sendStatus(c, 500);
    }
});
