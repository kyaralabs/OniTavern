import path from 'node:path';
import fs from 'node:fs';

import sanitize from 'sanitize-filename';
import { sync as writeFileAtomicSync } from 'write-file-atomic';

import { avatarToPng } from '../images.ts';
import { getImages, tryParse } from '../util.ts';
import { validateFileName } from '../middleware/validateFileName.ts';
import { createRouter, getQuery, getUpload, getUser, send, sendStatus } from '../routing.js';
import { getBody } from '../request-body.ts';
import { invalidateThumbnail } from './thumbnails.ts';
import cacheBuster from '../middleware/cacheBuster.ts';
import { inTurn } from './characters.ts';

export const router = createRouter();

router.post('/get', (c) => {
    const images = getImages(getUser(c).directories.avatars);
    return send(c, images);
});

router.post(
    '/delete',
    validateFileName('avatar'),
    inTurn((c) => {
        const body = getBody<'POST /api/avatars/delete'>(c);

        if (body.avatar !== sanitize(body.avatar)) {
            console.error('Malicious avatar name prevented');
            return sendStatus(c, 403);
        }

        const { directories } = getUser(c);
        const fileName = path.join(directories.avatars, body.avatar);

        if (fs.existsSync(fileName)) {
            fs.unlinkSync(fileName);
            invalidateThumbnail(directories, 'persona', body.avatar);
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

        try {
            // The uploaded file is removed as soon as it is read, so that it is gone before the answer, whatever
            // the answer is.
            const upload = await fs.promises.readFile(file.path).finally(() => fs.rmSync(file.path, { force: true }));

            const crop = tryParse(getQuery(c).crop);
            const image = await avatarToPng(upload, crop);

            // Remove previous thumbnail and bust cache if overwriting
            const body = getBody<'POST /api/avatars/upload'>(c);
            const { directories } = getUser(c);
            const filename = sanitize(body.overwrite_name || `${Date.now()}.png`);
            if (body.overwrite_name) {
                invalidateThumbnail(directories, 'persona', filename);
                cacheBuster.bust(c.env.incoming, c.env.outgoing);
            }

            const pathToNewFile = path.join(directories.avatars, filename);
            writeFileAtomicSync(pathToNewFile, image);
            return send(c, { path: filename });
        } catch (err) {
            console.error('Error uploading user avatar:', err);
            return send(c, 'Is not a valid image', 400);
        }
    }),
);
