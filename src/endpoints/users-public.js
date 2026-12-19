import crypto from 'node:crypto';

import storage from 'node-persist';
import { RateLimiterMemory, RateLimiterRes } from 'rate-limiter-flexible';
import { getIpAddress, retryAfter } from '../express-common.js';
import { color, Cache, getConfigValue } from '../util.js';
import {
    listUserAccounts,
    getUserAvatar,
    toKey,
    getPasswordHash,
    changeUserPassword,
    getAccountVersion,
} from '../users.js';
import { createRouter, getBody, sendJson, sendStatus } from '../routing.js';

const DISCREET_LOGIN = getConfigValue('enableDiscreetLogin', false, 'boolean');
const PREFER_REAL_IP_HEADER = getConfigValue('rateLimiting.preferRealIpHeader', false, 'boolean');
const LOGIN_POINTS = getConfigValue('rateLimiting.accountsLoginMaxAttempts', 5, 'number');
const RECOVER_POINTS = getConfigValue('rateLimiting.accountsRecoverMaxAttempts', 5, 'number');
const MFA_CACHE = new Cache(5 * 60 * 1000);

const generateRecoveryCode = () => Array.from({ length: 6 }, () => crypto.randomInt(0, 10)).join('');

export const router = createRouter();
const loginLimiter = new RateLimiterMemory({
    points: LOGIN_POINTS > 0 ? LOGIN_POINTS : Number.MAX_SAFE_INTEGER,
    duration: 60,
});
const recoverLimiter = new RateLimiterMemory({
    points: RECOVER_POINTS > 0 ? RECOVER_POINTS : Number.MAX_SAFE_INTEGER,
    duration: 300,
});

router.post('/list', async (c) => {
    try {
        if (DISCREET_LOGIN) {
            return sendStatus(c, 204);
        }

        const users = await listUserAccounts();
        /** @type {import('../users.js').UserViewModel[]} */
        const viewModels = await Promise.all(
            users
                .filter((user) => user.enabled)
                .map(async (user) => ({
                    handle: user.handle,
                    name: user.name,
                    created: user.created,
                    avatar: await getUserAvatar(user.handle),
                    password: !!user.password,
                })),
        );
        return sendJson(c, viewModels);
    } catch (error) {
        console.error('User list failed:', error);
        return sendStatus(c, 500);
    }
});

router.post('/login', async (c) => {
    const { incoming } = c.env;
    try {
        const body = getBody(c);
        if (!body.handle) {
            console.warn('Login failed: Missing required fields');
            return sendJson(c, { error: 'Missing required fields' }, 400);
        }

        const ip = getIpAddress(incoming, PREFER_REAL_IP_HEADER);
        await loginLimiter.consume(ip);

        /** @type {import('../users.js').User} */
        const user = await storage.getItem(toKey(body.handle));

        if (!user) {
            console.error('Login failed: User', body.handle, 'not found');
            return sendJson(c, { error: 'Incorrect credentials' }, 403);
        }

        if (!user.enabled) {
            console.warn('Login failed: User', user.handle, 'is disabled');
            return sendJson(c, { error: 'User is disabled' }, 403);
        }

        if (user.password && user.password !== getPasswordHash(body.password, user.salt)) {
            console.warn('Login failed: Incorrect password for', user.handle);
            return sendJson(c, { error: 'Incorrect credentials' }, 403);
        }

        if (!incoming.session) {
            console.error('Session not available');
            return sendStatus(c, 500);
        }

        await loginLimiter.delete(ip);
        incoming.session.handle = user.handle;
        incoming.session.version = getAccountVersion(user);
        console.info('Login successful:', user.handle, 'from', ip, 'at', new Date().toLocaleString());
        return sendJson(c, { handle: user.handle });
    } catch (error) {
        if (error instanceof RateLimiterRes) {
            console.error('Login failed: Rate limited from', getIpAddress(incoming, PREFER_REAL_IP_HEADER));
            retryAfter(c.env.outgoing, error);
            return sendJson(c, { error: 'Too many attempts. Try again later or recover your password.' }, 429);
        }

        console.error('Login failed:', error);
        return sendStatus(c, 500);
    }
});

router.post('/recover-step1', async (c) => {
    try {
        const body = getBody(c);
        if (!body.handle) {
            console.warn('Recover step 1 failed: Missing required fields');
            return sendJson(c, { error: 'Missing required fields' }, 400);
        }

        const ip = getIpAddress(c.env.incoming, PREFER_REAL_IP_HEADER);
        await recoverLimiter.consume(ip);

        /** @type {import('../users.js').User} */
        const user = await storage.getItem(toKey(body.handle));

        if (!user) {
            console.error('Recover step 1 failed: User', body.handle, 'not found');
            return sendJson(c, { error: 'User not found' }, 404);
        }

        if (!user.enabled) {
            console.error('Recover step 1 failed: User', user.handle, 'is disabled');
            return sendJson(c, { error: 'User is disabled' }, 403);
        }

        const mfaCode = generateRecoveryCode();
        console.log();
        console.log(color.blue(`${user.name}, your password recovery code is: `) + color.magenta(mfaCode));
        console.log();
        MFA_CACHE.set(user.handle, mfaCode);
        return sendStatus(c, 204);
    } catch (error) {
        if (error instanceof RateLimiterRes) {
            console.error(
                'Recover step 1 failed: Rate limited from',
                getIpAddress(c.env.incoming, PREFER_REAL_IP_HEADER),
            );
            retryAfter(c.env.outgoing, error);
            return sendJson(c, { error: 'Too many attempts. Try again later or contact your admin.' }, 429);
        }

        console.error('Recover step 1 failed:', error);
        return sendStatus(c, 500);
    }
});

router.post('/recover-step2', async (c) => {
    try {
        const body = getBody(c);
        if (!body.handle || !body.code) {
            console.warn('Recover step 2 failed: Missing required fields');
            return sendJson(c, { error: 'Missing required fields' }, 400);
        }

        /** @type {import('../users.js').User} */
        const user = await storage.getItem(toKey(body.handle));
        const ip = getIpAddress(c.env.incoming, PREFER_REAL_IP_HEADER);
        const rateLimit = await recoverLimiter.get(ip);

        if (rateLimit !== null && rateLimit.consumedPoints > recoverLimiter.points) {
            throw rateLimit;
        }

        if (!user) {
            console.error('Recover step 2 failed: User', body.handle, 'not found');
            return sendJson(c, { error: 'User not found' }, 404);
        }

        if (!user.enabled) {
            console.warn('Recover step 2 failed: User', user.handle, 'is disabled');
            return sendJson(c, { error: 'User is disabled' }, 403);
        }

        const mfaCode = MFA_CACHE.get(user.handle);

        if (body.code !== mfaCode) {
            await recoverLimiter.consume(ip);
            console.warn('Recover step 2 failed: Incorrect code');
            return sendJson(c, { error: 'Incorrect code' }, 403);
        }

        await changeUserPassword(toKey(user.handle), user, body.newPassword, c.env.incoming.session);
        await recoverLimiter.delete(ip);
        MFA_CACHE.remove(user.handle);
        return sendStatus(c, 204);
    } catch (error) {
        if (error instanceof RateLimiterRes) {
            console.error(
                'Recover step 2 failed: Rate limited from',
                getIpAddress(c.env.incoming, PREFER_REAL_IP_HEADER),
            );
            retryAfter(c.env.outgoing, error);
            return sendJson(c, { error: 'Too many attempts. Try again later or contact your admin.' }, 429);
        }

        console.error('Recover step 2 failed:', error);
        return sendStatus(c, 500);
    }
});
