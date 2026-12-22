import fs from 'node:fs';
import path from 'node:path';
import { Buffer } from 'node:buffer';

import sanitize from 'sanitize-filename';

import { clientRelativePath, encodeMediaPath, removeFileExtension, getImages, isPathUnderParent } from '../util.ts';
import { MEDIA_EXTENSIONS, MEDIA_REQUEST_TYPE } from '../constants.ts';
import { type Context, createRouter, decodeParam, getUser, requestPath, send, sendStatus } from '../routing.ts';
import { getBody } from '../request-body.ts';

/** Read /list/:folder? from the original address to preserve case. The router lowercases it for matching. */
function getFolderInAddress(c: Context): string {
    const folder = requestPath(c.env.incoming).split('/').filter(Boolean)[3] ?? '';
    return decodeParam(folder);
}

export const router = createRouter();

/**
 * Keeps a file that the body holds in base64 (`image`), under `filename` or the time, with `format` as its
 * extension, in the folder of a character if `ch_name` names one. Answers the path where it was kept.
 */
router.post('/upload', async (c) => {
    try {
        const body = getBody<'POST /api/images/upload'>(c);
        const { directories } = getUser(c);
        const { image, format } = body;

        if (!image) {
            return send(c, { error: 'No image data provided' }, 400);
        }

        if (!MEDIA_EXTENSIONS.includes(format)) {
            return send(c, { error: 'Invalid image format' }, 400);
        }

        let time = Date.now();
        const stem = body.filename ? removeFileExtension(body.filename) : time;
        const directory = body.ch_name
            ? path.join(directories.userImages, sanitize(body.ch_name))
            : directories.userImages;
        let pathToNewFile = path.join(directory, sanitize(`${stem}.${format}`));

        fs.mkdirSync(path.dirname(pathToNewFile), { recursive: true });
        const imageBuffer = Buffer.from(image, 'base64');
        // A file with no name never replaces one: if its time is taken, by an upload in the same millisecond
        // too, it takes the next free one. A named file replaces the file of that name.
        for (;;) {
            try {
                await fs.promises.writeFile(pathToNewFile, imageBuffer, {
                    flag: body.filename ? 'w' : 'wx',
                });
                break;
            } catch (error) {
                if (typeof error !== 'object' || error === null || !('code' in error) || error.code !== 'EEXIST') {
                    throw error;
                }
                pathToNewFile = path.join(path.dirname(pathToNewFile), `${++time}.${format}`);
            }
        }
        return send(c, { path: encodeMediaPath(clientRelativePath(directories.root, pathToNewFile)) });
    } catch (error) {
        console.error(error);
        return send(c, { error: 'Failed to save the image' }, 500);
    }
});

router.post('/list/:folder?', (c) => {
    const inAddress = getFolderInAddress(c);
    try {
        const body = getBody<'POST /api/images/list/:folder?'>(c);
        const { directories } = getUser(c);
        if (inAddress) {
            if (body.folder) {
                return send(c, { error: 'Folder specified in both URL and body' }, 400);
            }

            console.warn('Deprecated: Use POST /api/images/list with folder in request body');
        }

        const folder = inAddress || body.folder;
        if (!folder) {
            return send(c, { error: 'No folder specified' }, 400);
        }

        const directoryPath = path.join(directories.userImages, sanitize(folder));
        const type = Number(body.type ?? MEDIA_REQUEST_TYPE.IMAGE);
        const sort = body.sortField || 'date';
        const order = body.sortOrder || 'asc';

        if (!fs.existsSync(directoryPath)) {
            fs.mkdirSync(directoryPath, { recursive: true });
        }

        const images = getImages(directoryPath, sort === 'name' || sort === 'date' ? sort : 'none', type);
        if (order === 'desc') {
            images.reverse();
        }
        return send(c, images);
    } catch (error) {
        console.error(error);
        return send(c, { error: 'Unable to retrieve files' }, 500);
    }
});

router.post('/folders', (c) => {
    try {
        const directoryPath = getUser(c).directories.userImages;
        if (!fs.existsSync(directoryPath)) {
            fs.mkdirSync(directoryPath, { recursive: true });
        }

        const folders = fs
            .readdirSync(directoryPath, { withFileTypes: true })
            .filter((dirent) => dirent.isDirectory())
            .map((dirent) => dirent.name);

        return send(c, folders);
    } catch (error) {
        console.error(error);
        return send(c, { error: 'Unable to retrieve folders' }, 500);
    }
});

router.post('/delete', async (c) => {
    try {
        const body = getBody<'POST /api/images/delete'>(c);
        const { directories, profile } = getUser(c);
        if (!body.path) {
            return send(c, 'No path specified', 400);
        }

        // Old messages store raw names, including literal percent signs. Decode only escapes we emit.
        const decoded = body.path.replace(/%(?:25|23|3f|5c)/gi, (escape) => decodeURIComponent(escape));
        for (const name of [body.path, decoded]) {
            const file = path.join(directories.root, name);
            if (!isPathUnderParent(directories.userImages, file)) return send(c, 'Invalid path', 400);
            if (!fs.existsSync(file)) continue;
            fs.unlinkSync(file);
            console.info(`Deleted image: ${body.path} from ${profile.handle}`);
            return sendStatus(c, 200);
        }
        return send(c, 'File not found', 404);
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});
