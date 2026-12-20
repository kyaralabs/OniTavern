import path from 'node:path';
import fs from 'node:fs';

import { PUBLIC_DIRECTORIES } from '../constants.ts';
import { type Middleware, createRouter, send, sendStatus } from '../routing.js';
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

/**
 * List the folders in public/scripts/extensions that have a manifest.json.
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
