import fs from 'node:fs';
import path from 'node:path';
import { Buffer } from 'node:buffer';

import { HTTPException } from 'hono/http-exception';
import sanitize from 'sanitize-filename';

import { clientRelativePath, removeFileExtension, getImages, isPathUnderParent } from '../util.js';
import { MEDIA_EXTENSIONS, MEDIA_REQUEST_TYPE } from '../constants.js';
import { createRouter, getBody, getUser, send, sendStatus } from '../routing.js';

/**
 * @param {import('../routing.js').Context} c The request, to `/list/:folder?`
 * @returns {string} The folder that the address names, or an empty text. With its capitals, which the router
 * does not give: it matches the address in lower case.
 */
function getFolderInAddress(c) {
    const folder = c.env.incoming.path.split('/')[2] ?? '';
    try {
        return decodeURIComponent(folder);
    } catch {
        throw new HTTPException(400, { message: `Failed to decode param '${folder}'` });
    }
}

export const router = createRouter();

/**
 * Keeps a file that the body holds in base64 (`image`), under `filename` or the time, with `format` as its
 * extension, in the folder of a character if `ch_name` names one. Answers the path where it was kept.
 */
router.post('/upload', async (c) => {
    try {
        const body = getBody(c);
        const { directories } = getUser(c);
        if (!body) {
            return send(c, { error: 'No data provided' }, 400);
        }

        const { image, format } = body;

        if (!image) {
            return send(c, { error: 'No image data provided' }, 400);
        }

        const validFormat = MEDIA_EXTENSIONS.includes(format);
        if (!validFormat) {
            return send(c, { error: 'Invalid image format' }, 400);
        }

        // Constructing filename and path
        let filename;
        let time = Date.now();
        if (body.filename) {
            filename = `${removeFileExtension(body.filename)}.${format}`;
        } else {
            filename = `${time}.${format}`;
        }

        // if character is defined, save to a sub folder for that character
        let pathToNewFile = path.join(directories.userImages, sanitize(filename));
        if (body.ch_name) {
            pathToNewFile = path.join(directories.userImages, sanitize(body.ch_name), sanitize(filename));
        }

        fs.mkdirSync(path.dirname(pathToNewFile), { recursive: true });
        const imageBuffer = new Uint8Array(Buffer.from(image, 'base64'));
        // A file with no name never replaces one: if its time is taken, by an upload in the same millisecond
        // too, it takes the next free one. A named file replaces the file of that name.
        for (;;) {
            try {
                await fs.promises.writeFile(pathToNewFile, imageBuffer, {
                    flag: body.filename ? 'w' : 'wx',
                });
                break;
            } catch (error) {
                if (error.code !== 'EEXIST') {
                    throw error;
                }
                pathToNewFile = path.join(path.dirname(pathToNewFile), `${++time}.${format}`);
            }
        }
        return send(c, { path: clientRelativePath(directories.root, pathToNewFile) });
    } catch (error) {
        console.error(error);
        return send(c, { error: 'Failed to save the image' }, 500);
    }
});

router.post('/list/:folder?', (c) => {
    const inAddress = getFolderInAddress(c);
    try {
        const body = getBody(c);
        const { directories } = getUser(c);
        if (inAddress) {
            if (body.folder) {
                return send(c, { error: 'Folder specified in both URL and body' }, 400);
            }

            console.warn('Deprecated: Use POST /api/images/list with folder in request body');
            body.folder = inAddress;
        }

        if (!body.folder) {
            return send(c, { error: 'No folder specified' }, 400);
        }

        const directoryPath = path.join(directories.userImages, sanitize(body.folder));
        const type = Number(body.type ?? MEDIA_REQUEST_TYPE.IMAGE);
        const sort = body.sortField || 'date';
        const order = body.sortOrder || 'asc';

        if (!fs.existsSync(directoryPath)) {
            fs.mkdirSync(directoryPath, { recursive: true });
        }

        const images = getImages(directoryPath, sort, type);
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
        const body = getBody(c);
        const { directories, profile } = getUser(c);
        if (!body.path) {
            return send(c, 'No path specified', 400);
        }

        const pathToDelete = path.join(directories.root, body.path);
        if (!isPathUnderParent(directories.userImages, pathToDelete)) {
            return send(c, 'Invalid path', 400);
        }

        if (!fs.existsSync(pathToDelete)) {
            return send(c, 'File not found', 404);
        }

        fs.unlinkSync(pathToDelete);
        console.info(`Deleted image: ${body.path} from ${profile.handle}`);
        return sendStatus(c, 200);
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});
