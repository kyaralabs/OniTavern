import fs from 'node:fs';
import path from 'node:path';

import mime from 'mime-types';
import sanitize from 'sanitize-filename';
import { sync as writeFileAtomicSync } from 'write-file-atomic';

import { createRouter, getQuery, getUpload, getUser, send, sendStatus } from '../routing.js';
import { getBody } from '../request-body.ts';
import type { UserDirectoryList } from '../users.ts';
import { getImageBuffers } from '../util.ts';

type SpriteDirectories = Pick<UserDirectoryList, 'characters'>;
type RisuSprite = [label: string, base64: string];
type RisuCard = {
    data?: {
        name?: string;
        extensions?: {
            risuai?: { additionalAssets?: RisuSprite[]; emotions?: RisuSprite[] };
        };
    };
};

/** Route names can include a subfolder. A name from a card always names a single folder. */
function getSpritesPath(directories: SpriteDirectories, name: string, isSubfolder = name.includes('/')) {
    const parts = isSubfolder ? name.split('/', 2) : [name];
    const folders = parts.map((part) => sanitize(part));
    return folders.every(Boolean) ? path.join(directories.characters, ...folders) : null;
}

function prepareFolder(folder: string) {
    if (!fs.existsSync(folder)) fs.mkdirSync(folder, { recursive: true });
    return fs.statSync(folder).isDirectory();
}

/** Remove matching sprites regardless of the image extension. */
function removeSprites(folder: string, spriteName: string) {
    for (const file of fs.readdirSync(folder)) {
        if (path.parse(file).name === spriteName) fs.unlinkSync(path.join(folder, file));
    }
}

/**
 * Imports base64 encoded sprites from RisuAI character data.
 * The sprites are saved in the character's sprites folder.
 * The additionalAssets and emotions are removed from the data.
 */
export function importRisuSprites(directories: SpriteDirectories, data: RisuCard) {
    try {
        const name = data?.data?.name;
        const risuData = data?.data?.extensions?.risuai;

        // Not a Risu AI character
        if (!risuData || !name) {
            return;
        }

        const images = [
            ...(Array.isArray(risuData.additionalAssets) ? risuData.additionalAssets : []),
            ...(Array.isArray(risuData.emotions) ? risuData.emotions : []),
        ];
        if (!images.length) return;

        const spritesPath = getSpritesPath(directories, name, false);
        if (!spritesPath || !prepareFolder(spritesPath)) return;

        console.info(`RisuAI: Found ${images.length} sprites for ${name}. Writing to disk.`);
        const existing = new Set(fs.readdirSync(spritesPath).map((file) => path.parse(file).name));

        for (const [label, fileBase64] of images) {
            if (existing.has(label)) {
                console.warn(`RisuAI: The sprite ${label} for ${name} already exists. Skipping.`);
                continue;
            }

            const filename = label + '.png';
            const pathToFile = path.join(spritesPath, sanitize(filename));
            writeFileAtomicSync(pathToFile, fileBase64, { encoding: 'base64' });
        }

        // Remove additionalAssets and emotions from data (they are now in the sprites folder)
        delete risuData.additionalAssets;
        delete risuData.emotions;
    } catch (error) {
        console.error(error);
    }
}

/** Escape only characters that would end the path, start an escape or be read as a slash. */
function toAddressPart(part: string) {
    return part.replace(/[%#?\\]/g, (character) => encodeURIComponent(character));
}

export const router = createRouter();

router.get('/get', (c) => {
    const name = String(getQuery(c).name);
    const spritesPath = getSpritesPath(getUser(c).directories, name);
    let sprites: { label: string; path: string }[] = [];

    try {
        if (spritesPath && fs.existsSync(spritesPath) && fs.statSync(spritesPath).isDirectory()) {
            sprites = fs
                .readdirSync(spritesPath)
                .filter((file) => {
                    const mimeType = mime.lookup(file);
                    return mimeType && mimeType.startsWith('image/');
                })
                .map((file) => {
                    const pathToSprite = path.join(spritesPath, file);
                    const mtime = fs
                        .statSync(pathToSprite)
                        .mtime?.toISOString()
                        .replace(/[^0-9]/g, '')
                        .slice(0, 14);

                    const fileName = path.parse(pathToSprite).name.toLowerCase();
                    // Extract the label from the filename via regex, which can be suffixed with a sub-name, either connected with a dash or a dot.
                    // Examples: joy.png, joy-1.png, joy.expressive.png
                    const label = fileName.match(/^(.+?)(?:[-\\.].*?)?$/)?.[1] ?? fileName;

                    return {
                        label,
                        path:
                            `/characters/${name.split('/').map(toAddressPart).join('/')}/${toAddressPart(file)}` +
                            (mtime ? `?t=${mtime}` : ''),
                    };
                });
        }
    } catch (err) {
        console.error(err);
    }
    return send(c, sprites);
});

router.post('/delete', async (c) => {
    const body = getBody<'POST /api/sprites/delete'>(c);
    const { label, name } = body;
    const spriteName = body.spriteName || label;

    if (!spriteName || !name) {
        return sendStatus(c, 400);
    }

    try {
        const spritesPath = getSpritesPath(getUser(c).directories, name);

        // No sprites folder exists, or not a directory
        if (!spritesPath || !fs.existsSync(spritesPath) || !fs.statSync(spritesPath).isDirectory()) {
            return sendStatus(c, 404);
        }

        removeSprites(spritesPath, spriteName);

        return sendStatus(c, 200);
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});

router.post('/upload-zip', async (c) => {
    const file = getUpload(c);
    const { name } = getBody<'POST /api/sprites/upload-zip'>(c);

    if (!file || !name) {
        return sendStatus(c, 400);
    }

    try {
        const spritesPath = getSpritesPath(getUser(c).directories, name);

        // Invalid sprites path
        if (!spritesPath) {
            return sendStatus(c, 400);
        }

        if (!prepareFolder(spritesPath)) {
            return sendStatus(c, 404);
        }

        const sprites = await getImageBuffers(file.path);
        const files = fs.readdirSync(spritesPath);

        for (const [filename, buffer] of sprites) {
            // Remove existing sprite with the same label
            const existingFile = files.find((file) => path.parse(file).name === path.parse(filename).name);

            if (existingFile) {
                fs.unlinkSync(path.join(spritesPath, existingFile));
            }

            // Write sprite buffer to disk
            const pathToSprite = path.join(spritesPath, sanitize(filename));
            writeFileAtomicSync(pathToSprite, buffer);
        }

        // Remove uploaded ZIP file
        fs.unlinkSync(file.path);
        return send(c, { ok: true, count: sprites.length });
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});

router.post('/upload', async (c) => {
    const file = getUpload(c);
    const body = getBody<'POST /api/sprites/upload'>(c);
    const { label, name } = body;
    const spriteName = body.spriteName || label;

    if (!file || !label || !name) {
        return sendStatus(c, 400);
    }

    try {
        const spritesPath = getSpritesPath(getUser(c).directories, name);

        // Invalid sprites path
        if (!spritesPath) {
            return sendStatus(c, 400);
        }

        if (!prepareFolder(spritesPath)) {
            return sendStatus(c, 404);
        }

        removeSprites(spritesPath, spriteName);

        const filename = spriteName + path.parse(file.originalname).ext;
        const pathToFile = path.join(spritesPath, sanitize(filename));
        // Copy uploaded file to sprites folder
        fs.cpSync(file.path, pathToFile);
        // Remove uploaded file
        fs.unlinkSync(file.path);
        return send(c, { ok: true });
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});
