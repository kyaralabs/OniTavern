import path from 'node:path';
import fs from 'node:fs';

import express from 'express';

import { PUBLIC_DIRECTORIES } from '../constants.js';
import { getConfigValue } from '../util.js';

export const router = express.Router();

/**
 * Feature flag guard: don't allow calling any of the endpoints if extensions are disabled
 * @type {import('express').RequestHandler}
 */
const extensionsEnabledFeatureGuard = (_, response, next) => {
    const enabled = !!getConfigValue('extensions.enabled', true, 'boolean');
    if (!enabled) {
        response.sendStatus(404);
        return;
    }
    next();
};

router.use(extensionsEnabledFeatureGuard);

/**
 * Lists the built-in extensions: the folders of public/scripts/extensions that have a manifest.json.
 */
router.get('/discover', function (_request, response) {
    const extensions = fs
        .readdirSync(PUBLIC_DIRECTORIES.extensions, { withFileTypes: true })
        .filter(
            (f) => f.isDirectory() && fs.existsSync(path.join(PUBLIC_DIRECTORIES.extensions, f.name, 'manifest.json')),
        )
        .map((f) => ({ type: 'system', name: f.name }));

    return response.send(extensions);
});
