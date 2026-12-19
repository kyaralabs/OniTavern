import path from 'node:path';
import { promises as fsPromises } from 'node:fs';
import crypto from 'node:crypto';

import { RESPONSE_ALREADY_SENT } from '@hono/node-server/utils/response';
import storage from 'node-persist';
import { RateLimiterMemory, RateLimiterRes } from 'rate-limiter-flexible';

import {
    getUserAvatar,
    toKey,
    getPasswordHash,
    changeUserPassword,
    createBackupArchive,
    ensurePublicDirectoriesExist,
    toAvatarKey,
} from '../users.js';
import { createRouter, getBody, getUser, sendJson, sendStatus } from '../routing.js';
import { SETTINGS_FILE } from '../constants.js';
import { checkForNewContent, CONTENT_TYPES } from './content-manager.js';
import { inCharactersTurn } from './characters.js';
import { color, Cache, getConfigValue } from '../util.js';
import { getIpAddress, retryAfter } from '../express-common.js';

const RESET_POINTS = getConfigValue('rateLimiting.accountsResetMaxAttempts', 5, 'number');
const PREFER_REAL_IP_HEADER = getConfigValue('rateLimiting.preferRealIpHeader', false, 'boolean');
const RESET_CACHE = new Cache(5 * 60 * 1000);

const generateResetCode = () => Array.from({ length: 6 }, () => crypto.randomInt(0, 10)).join('');

export const router = createRouter();
const resetLimiter = new RateLimiterMemory({
    points: RESET_POINTS > 0 ? RESET_POINTS : Number.MAX_SAFE_INTEGER,
    duration: 300,
});

router.post('/logout', (c) => {
    try {
        const { incoming } = c.env;
        if (!incoming.session) {
            console.error('Session not available');
            return sendStatus(c, 500);
        }

        incoming.session.handle = null;
        incoming.session.csrfToken = null;
        incoming.session.version = null;
        incoming.session = null;
        return sendStatus(c, 204);
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});

router.get('/me', async (c) => {
    try {
        const visitor = getUser(c);
        if (!visitor) {
            return sendStatus(c, 403);
        }

        const user = visitor.profile;
        const viewModel = {
            handle: user.handle,
            name: user.name,
            avatar: await getUserAvatar(user.handle),
            admin: user.admin,
            password: !!user.password,
            created: user.created,
        };

        return sendJson(c, viewModel);
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});

router.post('/change-avatar', async (c) => {
    try {
        const body = getBody(c);
        const visitor = getUser(c);
        if (!body.handle) {
            console.warn('Change avatar failed: Missing required fields');
            return sendJson(c, { error: 'Missing required fields' }, 400);
        }

        if (body.handle !== visitor.profile.handle && !visitor.profile.admin) {
            console.error('Change avatar failed: Unauthorized');
            return sendJson(c, { error: 'Unauthorized' }, 403);
        }

        // An empty string clears the custom avatar.
        if (!body.avatar.startsWith('data:image/') && body.avatar !== '') {
            console.warn('Change avatar failed: Invalid data URL');
            return sendJson(c, { error: 'Invalid data URL' }, 400);
        }

        /** @type {import('../users.js').User} */
        const user = await storage.getItem(toKey(body.handle));

        if (!user) {
            console.error('Change avatar failed: User not found');
            return sendJson(c, { error: 'User not found' }, 404);
        }

        await storage.setItem(toAvatarKey(body.handle), body.avatar);

        return sendStatus(c, 204);
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});

router.post('/change-password', async (c) => {
    try {
        const body = getBody(c);
        const visitor = getUser(c);
        if (!body.handle) {
            console.warn('Change password failed: Missing required fields');
            return sendJson(c, { error: 'Missing required fields' }, 400);
        }

        if (body.handle !== visitor.profile.handle && !visitor.profile.admin) {
            console.error('Change password failed: Unauthorized');
            return sendJson(c, { error: 'Unauthorized' }, 403);
        }

        const key = toKey(body.handle);
        /** @type {import('../users.js').User} */
        const user = await storage.getItem(key);

        if (!user) {
            console.error('Change password failed: User not found');
            return sendJson(c, { error: 'User not found' }, 404);
        }

        if (!user.enabled) {
            console.error('Change password failed: User is disabled');
            return sendJson(c, { error: 'User is disabled' }, 403);
        }

        if (!visitor.profile.admin && user.password && user.password !== getPasswordHash(body.oldPassword, user.salt)) {
            console.error('Change password failed: Incorrect password');
            return sendJson(c, { error: 'Incorrect password' }, 403);
        }

        await changeUserPassword(key, user, body.newPassword, c.env.incoming.session);
        return sendStatus(c, 204);
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});

router.post('/backup', async (c) => {
    try {
        const body = getBody(c);
        const visitor = getUser(c);
        const allowFullDataBackup = !!getConfigValue('backups.allowFullDataBackup', true, 'boolean');

        if (!allowFullDataBackup) {
            console.warn('Backup failed: Full data backup is disabled in configuration');
            return sendJson(c, { error: 'Full data backup is disabled' }, 403);
        }

        const handle = body.handle;

        if (!handle || typeof handle !== 'string') {
            console.warn('Backup failed: Missing required fields');
            return sendJson(c, { error: 'Missing required fields' }, 400);
        }

        if (handle !== visitor.profile.handle && !visitor.profile.admin) {
            console.error('Backup failed: Unauthorized');
            return sendJson(c, { error: 'Unauthorized' }, 403);
        }

        if (handle !== visitor.profile.handle && !(await storage.getItem(toKey(handle)))) {
            console.warn('Backup failed: User not found');
            return sendJson(c, { error: 'User not found' }, 404);
        }

        await createBackupArchive(handle, c.env.outgoing);
        return RESPONSE_ALREADY_SENT;
    } catch (error) {
        console.error('Backup failed', error);
        return sendStatus(c, 500);
    }
});

router.post('/reset-settings', async (c) => {
    try {
        const body = getBody(c);
        const visitor = getUser(c);
        const password = body.password;

        if (visitor.profile.password && visitor.profile.password !== getPasswordHash(password, visitor.profile.salt)) {
            console.warn('Reset settings failed: Incorrect password');
            return sendJson(c, { error: 'Incorrect password' }, 403);
        }

        const pathToFile = path.join(visitor.directories.root, SETTINGS_FILE);
        await fsPromises.rm(pathToFile, { force: true });
        await checkForNewContent([visitor.directories], [CONTENT_TYPES.SETTINGS]);

        return sendStatus(c, 204);
    } catch (error) {
        console.error('Reset settings failed', error);
        return sendStatus(c, 500);
    }
});

router.post('/change-name', async (c) => {
    try {
        const body = getBody(c);
        const visitor = getUser(c);
        if (!body.name || !body.handle) {
            console.warn('Change name failed: Missing required fields');
            return sendJson(c, { error: 'Missing required fields' }, 400);
        }

        if (body.handle !== visitor.profile.handle && !visitor.profile.admin) {
            console.error('Change name failed: Unauthorized');
            return sendJson(c, { error: 'Unauthorized' }, 403);
        }

        /** @type {import('../users.js').User} */
        const user = await storage.getItem(toKey(body.handle));

        if (!user) {
            console.warn('Change name failed: User not found');
            return sendJson(c, { error: 'User not found' }, 404);
        }

        user.name = body.name;
        await storage.setItem(toKey(body.handle), user);

        return sendStatus(c, 204);
    } catch (error) {
        console.error('Change name failed', error);
        return sendStatus(c, 500);
    }
});

router.post('/reset-step1', async (c) => {
    try {
        const visitor = getUser(c);
        const ip = getIpAddress(c.env.incoming, PREFER_REAL_IP_HEADER);
        const rateLimit = await resetLimiter.get(ip);

        // Check for existing rate limits, but allow requesting a new code unless locked out
        if (rateLimit !== null && rateLimit.consumedPoints > resetLimiter.points) {
            throw rateLimit;
        }

        const resetCode = generateResetCode();
        console.log();
        console.log(color.magenta(`${visitor.profile.name}, your account reset code is: `) + color.red(resetCode));
        console.log();
        RESET_CACHE.set(visitor.profile.handle, resetCode);
        return sendStatus(c, 204);
    } catch (error) {
        if (error instanceof RateLimiterRes) {
            console.error(
                'Reset step 1 failed: Rate limited from',
                getIpAddress(c.env.incoming, PREFER_REAL_IP_HEADER),
            );
            retryAfter(c.env.outgoing, error);
            return sendJson(c, { error: 'Too many attempts. Try again later or contact your admin.' }, 429);
        }

        console.error('Reset step 1 failed:', error);
        return sendStatus(c, 500);
    }
});

router.post('/reset-step2', async (c) => {
    try {
        const body = getBody(c);
        const visitor = getUser(c);
        if (!body.code) {
            console.warn('Reset step 2 failed: Missing required fields');
            return sendJson(c, { error: 'Missing required fields' }, 400);
        }

        if (
            visitor.profile.password &&
            visitor.profile.password !== getPasswordHash(body.password, visitor.profile.salt)
        ) {
            console.warn('Reset step 2 failed: Incorrect password');
            return sendJson(c, { error: 'Incorrect password' }, 400);
        }

        const ip = getIpAddress(c.env.incoming, PREFER_REAL_IP_HEADER);
        const rateLimit = await resetLimiter.get(ip);

        if (rateLimit !== null && rateLimit.consumedPoints > resetLimiter.points) {
            throw rateLimit;
        }

        const code = RESET_CACHE.get(visitor.profile.handle);

        if (!code || code !== body.code) {
            await resetLimiter.consume(ip);
            console.warn('Reset step 2 failed: Incorrect code');
            return sendJson(c, { error: 'Incorrect code' }, 400);
        }

        console.info('Resetting account data:', visitor.profile.handle);
        // A save of a character that is under way would put the character back into the new folder.
        await inCharactersTurn(visitor.directories.root, async () => {
            await fsPromises.rm(visitor.directories.root, { recursive: true, force: true });

            await ensurePublicDirectoriesExist();
            await checkForNewContent([visitor.directories]);
        });

        await resetLimiter.delete(ip);
        RESET_CACHE.remove(visitor.profile.handle);
        return sendStatus(c, 204);
    } catch (error) {
        if (error instanceof RateLimiterRes) {
            console.error(
                'Reset step 2 failed: Rate limited from',
                getIpAddress(c.env.incoming, PREFER_REAL_IP_HEADER),
            );
            retryAfter(c.env.outgoing, error);
            return sendJson(c, { error: 'Too many attempts. Try again later or contact your admin.' }, 429);
        }

        console.error('Reset step 2 failed:', error);
        return sendStatus(c, 500);
    }
});
