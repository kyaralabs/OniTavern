import path from 'node:path';
import fs from 'node:fs';

import sanitize from 'sanitize-filename';
import { sync as writeFileSyncAtomic } from 'write-file-atomic';

import { UNSAFE_EXTENSIONS } from '../constants.ts';
import { createRouter, getUser, send, sendStatus } from '../routing.ts';
import { getBody } from '../request-body.ts';
import { clientRelativePath } from '../util.ts';

export const router = createRouter();

function uploadNameError(name: string) {
    if (!/^[a-zA-Z0-9_\-.]+$/.test(name)) {
        return "Illegal character in filename; only alphanumeric, '_', '-' are accepted.";
    }
    if (UNSAFE_EXTENSIONS.includes(path.extname(name).toLowerCase())) {
        return 'Forbidden file extension.';
    }
    if (name.startsWith('.')) {
        return "Filename cannot start with '.'";
    }
    if (sanitize(name) !== name) {
        return 'Reserved or long filename.';
    }
}

router.post('/sanitize-filename', async (c) => {
    try {
        const fileName = String(getBody<'POST /api/files/sanitize-filename'>(c).fileName);
        if (!fileName) {
            return send(c, 'No fileName specified', 400);
        }

        const sanitizedFilename = sanitize(fileName);
        return send(c, { fileName: sanitizedFilename });
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});

router.post('/upload', async (c) => {
    try {
        const body = getBody<'POST /api/files/upload'>(c);
        const user = getUser(c);
        if (!body.name) {
            return send(c, 'No upload name specified', 400);
        }

        if (!body.data) {
            return send(c, 'No upload data specified', 400);
        }

        const error = uploadNameError(body.name);
        if (error) return send(c, error, 400);

        const pathToUpload = path.join(user.directories.files, body.name);
        writeFileSyncAtomic(pathToUpload, body.data, 'base64');
        const url = clientRelativePath(user.directories.root, pathToUpload);
        console.info(`Uploaded file: ${url} from ${user.profile.handle}`);
        return send(c, { path: url });
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});

router.post('/delete', async (c) => {
    try {
        const body = getBody<'POST /api/files/delete'>(c);
        const user = getUser(c);
        if (!body.path) {
            return send(c, 'No path specified', 400);
        }

        const pathToDelete = path.join(user.directories.root, body.path);
        if (!pathToDelete.startsWith(user.directories.files)) {
            return send(c, 'Invalid path', 400);
        }

        if (!fs.existsSync(pathToDelete)) {
            return send(c, 'File not found', 404);
        }

        fs.unlinkSync(pathToDelete);
        console.info(`Deleted file: ${body.path} from ${user.profile.handle}`);
        return sendStatus(c, 200);
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});

router.post('/verify', async (c) => {
    try {
        const body = getBody<'POST /api/files/verify'>(c);
        const user = getUser(c);
        const verified: Record<string, boolean> = {};

        for (const url of body.urls) {
            const pathToVerify = path.join(user.directories.root, url);
            if (!pathToVerify.startsWith(user.directories.files)) {
                console.warn(`File verification: Invalid path: ${pathToVerify}`);
                continue;
            }
            verified[url] = fs.existsSync(pathToVerify);
        }

        return send(c, verified);
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});
