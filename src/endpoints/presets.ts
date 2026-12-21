import path from 'node:path';

import sanitize from 'sanitize-filename';

import { removeJsonFile, replaceJsonFile } from '../json-files.ts';
import { createRouter, getUser, send, sendStatus } from '../routing.ts';
import { getBody } from '../request-body.ts';
import { getDefaultPresetFile, getDefaultPresets } from './content-manager.ts';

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
    replaceJsonFile(fullpath, body.preset);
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
    return sendStatus(c, removeJsonFile(fullpath) ? 200 : 404);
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
