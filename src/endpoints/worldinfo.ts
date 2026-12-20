import fs from 'node:fs';
import path from 'node:path';

import sanitize from 'sanitize-filename';
import { sync as writeFileAtomicSync } from 'write-file-atomic';

import { createRouter, getUpload, getUser, send, sendJson, sendStatus } from '../routing.js';
import { getBody } from '../request-body.ts';
import type { UserDirectoryList } from '../users.ts';
import { tryParse } from '../util.ts';

/**
 * Files added by hand can contain any JSON value. A missing file gives the editor an empty
 * world and the character importer null.
 */
export function readWorldInfoFile(
    directories: Pick<UserDirectoryList, 'worlds'>,
    worldInfoName: string | number,
    allowDummy: boolean,
): unknown {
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
    return JSON.parse(worldInfoText);
}

export const router = createRouter();

router.post('/get', (c) => {
    const body = getBody<'POST /api/worldinfo/get'>(c);
    const { directories } = getUser(c);
    if (!body.name) {
        return sendStatus(c, 400);
    }

    const file = readWorldInfoFile(directories, body.name, true);

    return typeof file === 'number' ? sendJson(c, file) : send(c, file);
});

router.post('/delete', (c) => {
    const body = getBody<'POST /api/worldinfo/delete'>(c);
    const { directories } = getUser(c);
    if (!body.name) {
        return sendStatus(c, 400);
    }

    const filename = sanitize(`${body.name}.json`);
    const pathToWorldInfo = path.join(directories.worlds, filename);

    if (!fs.existsSync(pathToWorldInfo)) {
        throw new Error(`World info file ${filename} doesn't exist.`);
    }

    fs.unlinkSync(pathToWorldInfo);

    return sendStatus(c, 200);
});

router.post('/import', (c) => {
    const body = getBody<'POST /api/worldinfo/import'>(c);
    const { directories } = getUser(c);
    const upload = getUpload(c);
    if (!upload) return sendStatus(c, 400);

    const filename = `${path.parse(sanitize(upload.originalname)).name}.json`;

    let fileContents;

    if (body.convertedData) {
        fileContents = body.convertedData;
    } else {
        fileContents = fs.readFileSync(upload.path, 'utf8');
        fs.unlinkSync(upload.path);
    }

    const worldContent = tryParse(fileContents);
    if (!worldContent || typeof worldContent !== 'object' || !('entries' in worldContent)) {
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
    const body = getBody<'POST /api/worldinfo/edit'>(c);
    const { directories } = getUser(c);
    if (!body.name) {
        return send(c, 'World file must have a name', 400);
    }

    const filename = sanitize(`${body.name}.json`);
    const pathToFile = path.join(directories.worlds, filename);

    writeFileAtomicSync(pathToFile, JSON.stringify(body.data, null, 4));

    return send(c, { ok: true });
});
