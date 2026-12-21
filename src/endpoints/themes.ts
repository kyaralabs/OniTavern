import path from 'node:path';

import sanitize from 'sanitize-filename';

import { removeJsonFile, replaceJsonFile } from '../json-files.ts';
import { createRouter, getUser, sendStatus } from '../routing.ts';
import { getBody } from '../request-body.ts';

export const router = createRouter();

router.post('/save', (c) => {
    const body = getBody<'POST /api/themes/save'>(c);
    if (!body.name) {
        return sendStatus(c, 400);
    }

    const filename = path.join(getUser(c).directories.themes, sanitize(`${body.name}.json`));
    replaceJsonFile(filename, body);

    return sendStatus(c, 200);
});

router.post('/delete', (c) => {
    const body = getBody<'POST /api/themes/delete'>(c);
    if (!body.name) {
        return sendStatus(c, 400);
    }

    try {
        const filename = path.join(getUser(c).directories.themes, sanitize(`${body.name}.json`));
        if (!removeJsonFile(filename)) {
            console.error('Theme file not found:', filename);
            return sendStatus(c, 404);
        }
        return sendStatus(c, 200);
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});
