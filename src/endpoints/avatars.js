import path from 'node:path';
import fs from 'node:fs';

import sanitize from 'sanitize-filename';
import { sync as writeFileAtomicSync } from 'write-file-atomic';

import { avatarToPng } from '../images.js';
import { getImages, tryParse } from '../util.js';
import { validateFileName } from '../middleware/validateFileName.js';
import { createRouter, getBody, getQuery, getUpload, getUser, send, sendStatus } from '../routing.js';
import { invalidateThumbnail } from './thumbnails.js';
import cacheBuster from '../middleware/cacheBuster.js';
import { inCharactersTurn } from './characters.js';

export const router = createRouter();

router.post('/get', (c) => {
    const images = getImages(getUser(c).directories.avatars);
    return send(c, images);
});

/**
 * Makes a route handler take turns with the other changes to the avatars of the user, and with the reset and the purge
 * of that user, which wait for the same turns. Encoding a large upload takes a while, and it must not be written once a
 * later upload, deletion or reset is done.
 * @param {(c: import('hono').Context) => Response | Promise<Response>} handler Route handler
 * @returns {(c: import('hono').Context) => Promise<Response>} The handler, run in turn
 */
const inTurn = (handler) => (c) => inCharactersTurn(getUser(c).directories.root, () => handler(c));

router.post(
    '/delete',
    validateFileName('avatar'),
    inTurn((c) => {
        const body = getBody(c);
        if (!body) return sendStatus(c, 400);

        if (body.avatar !== sanitize(body.avatar)) {
            console.error('Malicious avatar name prevented');
            return sendStatus(c, 403);
        }

        const { directories } = getUser(c);
        const fileName = path.join(directories.avatars, sanitize(body.avatar));

        if (fs.existsSync(fileName)) {
            fs.unlinkSync(fileName);
            invalidateThumbnail(directories, 'persona', sanitize(body.avatar));
            return send(c, { result: 'ok' });
        }

        return sendStatus(c, 404);
    }),
);

router.post(
    '/upload',
    validateFileName('overwrite_name'),
    inTurn(async (c) => {
        const file = getUpload(c);
        if (!file) return sendStatus(c, 400);

        const pathToUpload = path.join(file.destination, file.filename);
        try {
            // The uploaded file is removed as soon as it is read, so that it is gone before the answer, whatever
            // the answer is.
            const upload = await fs.promises
                .readFile(pathToUpload)
                .finally(() => fs.rmSync(pathToUpload, { force: true }));

            const crop = tryParse(getQuery(c).crop);
            const image = await avatarToPng(upload, crop);

            // Remove previous thumbnail and bust cache if overwriting
            const body = getBody(c);
            const { directories } = getUser(c);
            if (body.overwrite_name) {
                invalidateThumbnail(directories, 'persona', sanitize(body.overwrite_name));
                cacheBuster.bust(c.env.incoming, c.env.outgoing);
            }

            const filename = sanitize(body.overwrite_name || `${Date.now()}.png`);
            const pathToNewFile = path.join(directories.avatars, filename);
            writeFileAtomicSync(pathToNewFile, image);
            return send(c, { path: filename });
        } catch (err) {
            console.error('Error uploading user avatar:', err);
            return send(c, 'Is not a valid image', 400);
        }
    }),
);
