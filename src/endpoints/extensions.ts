import { type Middleware, createRouter, send, sendStatus } from '../routing.ts';
import { getConfigValue } from '../util.ts';

export const router = createRouter();

/** Hide the extension routes when extensions are disabled. */
const extensionsEnabledFeatureGuard: Middleware = async (c, next) => {
    if (!getConfigValue('extensions.enabled', true, 'boolean')) {
        return sendStatus(c, 404);
    }
    await next();
};

router.use(extensionsEnabledFeatureGuard);

// These identifiers are also used in saved extension settings and scripts.
const extensions = [
    'attachments',
    'caption',
    'connection-manager',
    'expressions',
    'gallery',
    'memory',
    'quick-reply',
    'regex',
    'stable-diffusion',
    'token-counter',
    'tts',
    'vectors',
].map((name) => ({ type: 'system', name }));

router.get('/discover', (c) => send(c, extensions));
