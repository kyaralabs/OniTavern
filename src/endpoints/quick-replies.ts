import path from 'node:path';

import sanitize from 'sanitize-filename';

import { removeJsonFile, replaceJsonFile } from '../json-files.ts';
import { createRouter, getUser, sendStatus } from '../routing.ts';
import { getBody } from '../request-body.ts';

export const router = createRouter();

router.post('/save', (c) => {
    const body = getBody<'POST /api/quick-replies/save'>(c);
    if (!body.name) {
        return sendStatus(c, 400);
    }

    const filename = path.join(getUser(c).directories.quickreplies, sanitize(`${body.name}.json`));
    replaceJsonFile(filename, body);

    return sendStatus(c, 200);
});

router.post('/delete', (c) => {
    const body = getBody<'POST /api/quick-replies/delete'>(c);
    if (!body.name) {
        return sendStatus(c, 400);
    }

    const filename = path.join(getUser(c).directories.quickreplies, sanitize(`${body.name}.json`));
    removeJsonFile(filename);

    return sendStatus(c, 200);
});
