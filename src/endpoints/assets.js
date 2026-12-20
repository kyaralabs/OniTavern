import path from 'node:path';
import fs from 'node:fs';
import { pipeline } from 'node:stream/promises';

import mime from 'mime-types';
import sanitize from 'sanitize-filename';
import fetch from 'node-fetch';

import { UNSAFE_EXTENSIONS } from '../constants.ts';
import { createRouter, getBody, getQuery, getUser, send, sendStatus } from '../routing.js';
import { clientRelativePath, isValidUrl, uuidv4 } from '../util.ts';
import { getHostFromUrl, isHostWhitelisted } from './content-manager.js';

const VALID_CATEGORIES = ['bgm', 'ambient', 'blip', 'live2d', 'vrm', 'character', 'temp'];

/**
 * Validates the input filename for the asset.
 * @param {string} inputFilename Input filename
 * @returns {{error: boolean, message?: string}} Whether validation failed, and why if so
 */
export function validateAssetFileName(inputFilename) {
    if (!/^[a-zA-Z0-9_\-.]+$/.test(inputFilename)) {
        return {
            error: true,
            message: "Illegal character in filename; only alphanumeric, '_', '-' are accepted.",
        };
    }

    const inputExtension = path.extname(inputFilename).toLowerCase();
    if (UNSAFE_EXTENSIONS.some((ext) => ext === inputExtension)) {
        return {
            error: true,
            message: 'Forbidden file extension.',
        };
    }

    if (inputFilename.startsWith('.')) {
        return {
            error: true,
            message: "Filename cannot start with '.'",
        };
    }

    if (sanitize(inputFilename) !== inputFilename) {
        return {
            error: true,
            message: 'Reserved or long filename.',
        };
    }

    return { error: false };
}

/**
 * A category can also arrive as a one-item array in a form or query.
 * @param {unknown} value
 */
function getCategory(value) {
    return VALID_CATEGORIES.find((category) => category == value);
}

/**
 * @param {string} dir Directory to search recursively
 * @param {string[]} files Files found so far
 */
function getFiles(dir, files = []) {
    if (!fs.existsSync(dir)) return files;

    for (const file of fs.readdirSync(dir, { withFileTypes: true })) {
        const name = path.join(dir, file.name);
        if (file.isDirectory()) {
            getFiles(name, files);
        } else {
            files.push(name);
        }
    }
    return files;
}

/** @param {string} assets The user's assets directory */
function ensureFoldersExist(assets) {
    for (const category of VALID_CATEGORIES) {
        const folder = path.join(assets, category);
        if (fs.existsSync(folder)) {
            if (fs.statSync(folder).isDirectory()) continue;
            fs.unlinkSync(folder);
        }
        fs.mkdirSync(folder, { recursive: true });
    }
}

/** @param {string} folder */
function listFolder(folder) {
    return fs.readdirSync(folder).filter((filename) => filename !== '.placeholder');
}

/** @param {import('../users.ts').UserDirectoryList} directories */
function listAssets({ assets, root }) {
    const output = {};
    try {
        if (!fs.existsSync(assets) || !fs.statSync(assets).isDirectory()) return output;

        ensureFoldersExist(assets);
        for (const entry of fs.readdirSync(assets, { withFileTypes: true })) {
            const folder = entry.name;
            if (!entry.isDirectory() || folder === 'temp') continue;

            const directory = path.join(assets, folder);
            if (folder === 'live2d') {
                output.live2d = [];
                for (const file of getFiles(directory)) {
                    if (file.includes('model') && file.endsWith('.json')) {
                        output.live2d.push(clientRelativePath(root, file));
                    }
                }
            } else if (folder === 'vrm') {
                output.vrm = { model: [], animation: [] };
                for (const kind of ['model', 'animation']) {
                    for (const file of getFiles(path.join(directory, kind))) {
                        if (!file.endsWith('.placeholder')) {
                            output.vrm[kind].push(clientRelativePath(root, file));
                        }
                    }
                }
            } else {
                output[folder] = listFolder(directory).map((file) => `assets/${folder}/${file}`);
            }
        }
    } catch (err) {
        // A folder that cannot be read leaves the assets already found in the list.
        console.error(err);
    }
    return output;
}

export const router = createRouter();

router.post('/get', (c) => send(c, listAssets(getUser(c).directories)));

router.post('/download', async (c) => {
    const controller = new AbortController();
    try {
        const body = getBody(c);
        if (!isValidUrl(body.url)) {
            console.warn('Asset download failed: Must be a valid URL');
            return sendStatus(c, 400);
        }

        const url = String(body.url);
        const host = getHostFromUrl(url);
        if (!isHostWhitelisted(host)) {
            console.error(
                `Received an import for "${host}", but site is not whitelisted. This domain must be added to the config key "whitelistImportDomains" to allow import from this source.`,
            );
            return sendStatus(c, 404);
        }

        const category = getCategory(body.category);
        if (!category) {
            console.error('Bad request: unsupported asset category.');
            return sendStatus(c, 400);
        }

        const { assets } = getUser(c).directories;
        ensureFoldersExist(assets);
        const validation = validateAssetFileName(body.filename);
        if (validation.error) return send(c, validation.message, 400);

        const filePath = path.join(assets, category, body.filename);
        console.info('Request received to download', url, 'to', filePath);

        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok || res.body === null) {
            throw new Error(`Unexpected response ${res.statusText}`);
        }

        // Clear an unfinished download left by older versions. Each new transfer owns a separate file,
        // even when two requests download the same name.
        const temp = path.join(assets, 'temp');
        await fs.promises.rm(path.join(temp, body.filename), { force: true });
        const tempPath = path.join(temp, `.${uuidv4()}`);
        const file = await fs.promises.open(tempPath, 'wx');
        let installed = false;
        try {
            await pipeline(res.body, file.createWriteStream());
            if (category === 'character') {
                const contentType = mime.lookup(filePath) || 'application/octet-stream';
                return c.body(await fs.promises.readFile(tempPath), 200, { 'Content-Type': contentType });
            }

            if (category !== 'temp') {
                fs.copyFileSync(tempPath, filePath);
            }
            installed = true;
        } finally {
            // Preserve a card response or the original transfer error if cleanup also fails.
            const cleanup = fs.promises.unlink(tempPath);
            if (installed) await cleanup;
            else await cleanup.catch(console.error);
        }
        return sendStatus(c, 200);
    } catch (error) {
        // A bad status or a local file error can leave the host sending an unread body.
        controller.abort();
        console.error(error);
        return sendStatus(c, 500);
    }
});

router.post('/delete', async (c) => {
    const { category: inputCategory, filename } = getBody(c);
    const category = getCategory(inputCategory);
    if (!category) {
        console.error('Bad request: unsupported asset category.');
        return sendStatus(c, 400);
    }

    const validation = validateAssetFileName(filename);
    if (validation.error) return send(c, validation.message, 400);

    const filePath = path.join(getUser(c).directories.assets, category, filename);
    console.info('Request received to delete', category, filePath);

    try {
        if (!fs.existsSync(filePath)) {
            console.error('Asset not found.');
            return sendStatus(c, 400);
        }

        await fs.promises.unlink(filePath);
        console.info('Asset deleted.');
        return sendStatus(c, 200);
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});

router.post('/character', (c) => {
    const query = getQuery(c);
    if (query.name === undefined) return sendStatus(c, 400);

    // Keep accepting names that need sanitizing.
    const name = sanitize(query.name.toString());
    const category = getCategory(query.category);
    if (!category) {
        console.error('Bad request: unsupported asset category.');
        return sendStatus(c, 400);
    }

    const folder = path.join(getUser(c).directories.characters, name, category);
    try {
        if (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) return send(c, []);

        if (category === 'live2d') {
            const models = [];
            for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
                if (!entry.isDirectory()) continue;

                for (const file of fs.readdirSync(path.join(folder, entry.name))) {
                    if (file.includes('model') && file.endsWith('.json')) {
                        models.push(path.join('characters', name, category, entry.name, file));
                    }
                }
            }
            return send(c, models);
        }

        return send(
            c,
            listFolder(folder).map((file) => `/characters/${name}/${category}/${file}`),
        );
    } catch (err) {
        console.error(err);
        return sendStatus(c, 500);
    }
});
