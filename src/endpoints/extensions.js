import path from 'node:path';
import fs from 'node:fs';

import { PUBLIC_DIRECTORIES } from '../constants.js';
import { createRouter, send, sendStatus } from '../routing.js';
import { getConfigValue } from '../util.js';

export const router = createRouter();

/**
 * Feature flag guard: don't allow calling any of the endpoints if extensions are disabled
 * @type {import('../routing.js').Middleware}
 */
async function extensionsEnabledFeatureGuard(c, next) {
    if (!getConfigValue('extensions.enabled', true, 'boolean')) {
        return sendStatus(c, 404);
    }
    await next();
}

router.use(extensionsEnabledFeatureGuard);

/**
 * Lists the built-in extensions: the folders of public/scripts/extensions that have a manifest.json.
 */
router.get('/discover', (c) => {
    const extensions = fs
        .readdirSync(PUBLIC_DIRECTORIES.extensions, { withFileTypes: true })
        .filter(
            (f) => f.isDirectory() && fs.existsSync(path.join(PUBLIC_DIRECTORIES.extensions, f.name, 'manifest.json')),
        )
        .map((f) => ({ type: 'system', name: f.name }));

    return send(c, extensions);
});
