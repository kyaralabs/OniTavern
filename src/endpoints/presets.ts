import fs from 'node:fs';
import path from 'node:path';

import sanitize from 'sanitize-filename';
import { sync as writeFileAtomicSync } from 'write-file-atomic';

import { createRouter, getUser, send, sendStatus } from '../routing.js';
import { getBody } from '../request-body.ts';
import { getDefaultPresetFile, getDefaultPresets } from './content-manager.js';

import type { UserDirectoryList } from '../users.ts';

function presetFolder(apiId: string, directories: UserDirectoryList) {
    switch (apiId) {
        case 'openai':
            return directories.openAI_Settings;
        case 'reasoning':
            return directories.reasoning;
        default:
            return null;
    }
}

export const router = createRouter();

router.post('/save', (c) => {
    const body = getBody<'POST /api/presets/save'>(c);
    const name = sanitize(body.name);
    if (!body.preset || !name) {
        return sendStatus(c, 400);
    }

    const folder = presetFolder(body.apiId, getUser(c).directories);
    if (!folder) {
        return sendStatus(c, 400);
    }

    const fullpath = path.join(folder, name + '.json');
    writeFileAtomicSync(fullpath, JSON.stringify(body.preset, null, 4), 'utf-8');
    return send(c, { name });
});

router.post('/delete', (c) => {
    const body = getBody<'POST /api/presets/delete'>(c);
    const name = sanitize(body.name);
    if (!name) {
        return sendStatus(c, 400);
    }

    const folder = presetFolder(body.apiId, getUser(c).directories);
    if (!folder) {
        return sendStatus(c, 400);
    }

    const fullpath = path.join(folder, name + '.json');

    if (fs.existsSync(fullpath)) {
        fs.unlinkSync(fullpath);
        return sendStatus(c, 200);
    } else {
        return sendStatus(c, 404);
    }
});

router.post('/restore', (c) => {
    const body = getBody<'POST /api/presets/restore'>(c);
    try {
        const folder = presetFolder(body.apiId, getUser(c).directories);
        const name = sanitize(body.name);
        const defaultPresets = getDefaultPresets(getUser(c).directories);

        const defaultPreset = defaultPresets.find((p) => p.name === name && p.folder === folder);

        return send(c, {
            isDefault: !!defaultPreset,
            preset: defaultPreset ? getDefaultPresetFile(defaultPreset.filename) || {} : {},
        });
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});
