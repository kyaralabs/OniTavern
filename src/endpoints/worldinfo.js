import fs from 'node:fs';
import path from 'node:path';

import sanitize from 'sanitize-filename';
import _ from 'lodash';
import { sync as writeFileAtomicSync } from 'write-file-atomic';
import { createRouter, getBody, getUpload, getUser, send, sendJson, sendStatus } from '../routing.js';
import { tryParse } from '../util.js';

/**
 * Reads a World Info file and returns its contents
 * @param {import('../users.js').UserDirectoryList} directories User directories
 * @param {string} worldInfoName Name of the World Info file
 * @param {boolean} allowDummy If true, returns an empty object if the file doesn't exist
 * @returns {object} World Info file contents
 */
export function readWorldInfoFile(directories, worldInfoName, allowDummy) {
    const dummyObject = allowDummy ? { entries: {} } : null;

    if (!worldInfoName) {
        return dummyObject;
    }

    const filename = sanitize(`${worldInfoName}.json`);
    const pathToWorldInfo = path.join(directories.worlds, filename);

    if (!fs.existsSync(pathToWorldInfo)) {
        console.error(`World info file ${filename} doesn't exist.`);
        return dummyObject;
    }

    const worldInfoText = fs.readFileSync(pathToWorldInfo, 'utf8');
    const worldInfo = JSON.parse(worldInfoText);
    return worldInfo;
}

export const router = createRouter();

router.post('/list', async (c) => {
    try {
        const { directories } = getUser(c);
        const data = [];
        const jsonFiles = (await fs.promises.readdir(directories.worlds, { withFileTypes: true }))
            .filter((file) => file.isFile() && path.extname(file.name).toLowerCase() === '.json')
            .sort((a, b) => a.name.localeCompare(b.name));

        for (const file of jsonFiles) {
            try {
                const filePath = path.join(directories.worlds, file.name);
                const fileContents = await fs.promises.readFile(filePath, 'utf8');
                const fileContentsParsed = tryParse(fileContents) || {};
                const fileExtensions = fileContentsParsed?.extensions || {};
                const fileNameWithoutExt = path.parse(file.name).name;
                const fileData = {
                    file_id: fileNameWithoutExt,
                    name: fileContentsParsed?.name || fileNameWithoutExt,
                    extensions: _.isObjectLike(fileExtensions) ? fileExtensions : {},
                };
                data.push(fileData);
            } catch (err) {
                console.warn(`Error reading or parsing World Info file ${file.name}:`, err);
            }
        }

        return send(c, data);
    } catch (err) {
        console.error('Error reading World Info directory:', err);
        return sendStatus(c, 500);
    }
});

router.post('/get', (c) => {
    const body = getBody(c);
    const { directories } = getUser(c);
    if (!body?.name) {
        return sendStatus(c, 400);
    }

    const file = readWorldInfoFile(directories, body.name, true);

    return typeof file === 'number' ? sendJson(c, file) : send(c, file);
});

router.post('/delete', (c) => {
    const body = getBody(c);
    const { directories } = getUser(c);
    if (!body?.name) {
        return sendStatus(c, 400);
    }

    const worldInfoName = body.name;
    const filename = sanitize(`${worldInfoName}.json`);
    const pathToWorldInfo = path.join(directories.worlds, filename);

    if (!fs.existsSync(pathToWorldInfo)) {
        throw new Error(`World info file ${filename} doesn't exist.`);
    }

    fs.unlinkSync(pathToWorldInfo);

    return sendStatus(c, 200);
});

router.post('/import', (c) => {
    const body = getBody(c);
    const { directories } = getUser(c);
    const upload = getUpload(c);
    if (!upload) return sendStatus(c, 400);

    const filename = `${path.parse(sanitize(upload.originalname)).name}.json`;

    let fileContents;

    if (body.convertedData) {
        fileContents = body.convertedData;
    } else {
        const pathToUpload = path.join(upload.destination, upload.filename);
        fileContents = fs.readFileSync(pathToUpload, 'utf8');
        fs.unlinkSync(pathToUpload);
    }

    try {
        const worldContent = JSON.parse(fileContents);
        if (!('entries' in worldContent)) {
            throw new Error('File must contain a world info entries list');
        }
    } catch (err) {
        return send(c, 'Is not a valid world info file', 400);
    }

    const pathToNewFile = path.join(directories.worlds, filename);
    const worldName = path.parse(pathToNewFile).name;

    if (!worldName) {
        return send(c, 'World file must have a name', 400);
    }

    writeFileAtomicSync(pathToNewFile, fileContents);
    return send(c, { name: worldName });
});

router.post('/edit', (c) => {
    const body = getBody(c);
    const { directories } = getUser(c);
    if (!body) {
        return sendStatus(c, 400);
    }

    if (!body.name) {
        return send(c, 'World file must have a name', 400);
    }

    try {
        if (!('entries' in body.data)) {
            throw new Error('World info must contain an entries list');
        }
    } catch (err) {
        return send(c, 'Is not a valid world info file', 400);
    }

    const filename = sanitize(`${body.name}.json`);
    const pathToFile = path.join(directories.worlds, filename);

    writeFileAtomicSync(pathToFile, JSON.stringify(body.data, null, 4));

    return send(c, { ok: true });
});
