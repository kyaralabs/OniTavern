import fs from 'node:fs';
import path from 'node:path';

import sanitize from 'sanitize-filename';
import { sync as writeFileAtomicSync } from 'write-file-atomic';

import { createRouter, getBody, getUser, sendStatus } from '../routing.js';

export const router = createRouter();

router.post('/save', (c) => {
    const body = getBody(c);
    if (!body || !body.name) {
        return sendStatus(c, 400);
    }

    const filename = path.join(getUser(c).directories.quickreplies, sanitize(`${body.name}.json`));
    writeFileAtomicSync(filename, JSON.stringify(body, null, 4), 'utf8');

    return sendStatus(c, 200);
});

router.post('/delete', (c) => {
    const body = getBody(c);
    if (!body || !body.name) {
        return sendStatus(c, 400);
    }

    const filename = path.join(getUser(c).directories.quickreplies, sanitize(`${body.name}.json`));
    if (fs.existsSync(filename)) {
        fs.unlinkSync(filename);
    }

    return sendStatus(c, 200);
});
