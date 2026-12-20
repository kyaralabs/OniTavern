import fs from 'node:fs';
import path from 'node:path';

import sanitize from 'sanitize-filename';
import { sync as writeFileAtomicSync } from 'write-file-atomic';

import { createRouter, getBody, getUser, send, sendStatus } from '../routing.js';
import { getDefaultPresetFile, getDefaultPresets } from './content-manager.js';

/**
 * Gets the folder and extension for the preset settings based on the API source ID.
 * @param {string} apiId API source ID
 * @param {import('../users.ts').UserDirectoryList} directories User directories
 * @returns {{folder: string?, extension: string?}} Object containing the folder and extension for the preset settings
 */
function getPresetSettingsByAPI(apiId, directories) {
    switch (apiId) {
        case 'openai':
            return { folder: directories.openAI_Settings, extension: '.json' };
        case 'reasoning':
            return { folder: directories.reasoning, extension: '.json' };
        default:
            return { folder: null, extension: null };
    }
}

export const router = createRouter();

router.post('/save', (c) => {
    const body = getBody(c);
    const name = sanitize(body.name);
    if (!body.preset || !name) {
        return sendStatus(c, 400);
    }

    const settings = getPresetSettingsByAPI(body.apiId, getUser(c).directories);
    const filename = name + settings.extension;

    if (!settings.folder) {
        return sendStatus(c, 400);
    }

    const fullpath = path.join(settings.folder, filename);
    writeFileAtomicSync(fullpath, JSON.stringify(body.preset, null, 4), 'utf-8');
    return send(c, { name });
});

router.post('/delete', (c) => {
    const body = getBody(c);
    const name = sanitize(body.name);
    if (!name) {
        return sendStatus(c, 400);
    }

    const settings = getPresetSettingsByAPI(body.apiId, getUser(c).directories);
    const filename = name + settings.extension;

    if (!settings.folder) {
        return sendStatus(c, 400);
    }

    const fullpath = path.join(settings.folder, filename);

    if (fs.existsSync(fullpath)) {
        fs.unlinkSync(fullpath);
        return sendStatus(c, 200);
    } else {
        return sendStatus(c, 404);
    }
});

router.post('/restore', (c) => {
    const body = getBody(c);
    try {
        const settings = getPresetSettingsByAPI(body.apiId, getUser(c).directories);
        const name = sanitize(body.name);
        const defaultPresets = getDefaultPresets(getUser(c).directories);

        const defaultPreset = defaultPresets.find((p) => p.name === name && p.folder === settings.folder);

        const result = { isDefault: false, preset: {} };

        if (defaultPreset) {
            result.isDefault = true;
            result.preset = getDefaultPresetFile(defaultPreset.filename) || {};
        }

        return send(c, result);
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});
