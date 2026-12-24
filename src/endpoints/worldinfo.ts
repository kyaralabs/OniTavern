import fs from 'node:fs';
import path from 'node:path';

import { isDeepStrictEqual } from 'node:util';
import sanitize from 'sanitize-filename';

import { retargetCharacterLore } from '../character-storage.ts';
import { retargetChatLore } from '../chat-lore.ts';
import { SETTINGS_FILE } from '../constants.ts';
import { saveSettings } from './settings.ts';
import { readJsonFile, removeJsonFile, replaceJsonFile, replaceJsonText } from '../json-files.ts';
import { type Visitor, createRouter, getUpload, getUser, send, sendJson, sendStatus } from '../routing.ts';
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
    const world = readJsonFile(path.join(directories.worlds, filename));
    if (world === undefined) {
        console.error(`World info file ${filename} doesn't exist.`);
        return dummyObject;
    }

    return world;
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

    if (!removeJsonFile(pathToWorldInfo)) {
        throw new Error(`World info file ${filename} doesn't exist.`);
    }

    return sendStatus(c, 200);
});

router.post('/import', (c) => {
    const body = getBody<'POST /api/worldinfo/import'>(c);
    const { directories } = getUser(c);
    const upload = getUpload(c);
    if (!upload) return sendStatus(c, 400);

    const filename = `${path.parse(sanitize(upload.originalname)).name}.json`;

    const fileContents = body.convertedData || fs.readFileSync(upload.path, 'utf8');
    const worldContent = tryParse(fileContents);
    if (!worldContent || typeof worldContent !== 'object' || !('entries' in worldContent)) {
        return send(c, 'Is not a valid world info file', 400);
    }

    const pathToNewFile = path.join(directories.worlds, filename);
    const worldName = path.parse(pathToNewFile).name;

    if (!worldName) {
        return send(c, 'World file must have a name', 400);
    }

    replaceJsonText(pathToNewFile, fileContents);
    return send(c, { name: worldName });
});

function retargetSettings(user: Visitor, previous: string, next: string) {
    const settings = readJsonFile(path.join(user.directories.root, SETTINGS_FILE));
    if (!settings || typeof settings !== 'object') throw new Error('Could not read settings');
    const before = JSON.stringify(settings);
    function replace(list: unknown) {
        if (Array.isArray(list)) {
            for (const [i, name] of list.entries()) if (name === previous) list[i] = next;
        }
    }

    const saved = settings as {
        world_info_settings?: { world_info?: unknown };
        world_info?: unknown;
        power_user?: {
            persona_description_lorebook?: string;
            persona_descriptions?: Record<string, { lorebook?: string }>;
        };
    };
    const source = saved.world_info_settings ?? saved;
    const links = source.world_info as { globalSelect?: unknown; charLore?: { extraBooks?: unknown }[] } | undefined;
    replace(links?.globalSelect);
    if (Array.isArray(links?.charLore)) for (const card of links.charLore) replace(card?.extraBooks);

    const power = saved.power_user;
    if (power?.persona_description_lorebook === previous) power.persona_description_lorebook = next;
    for (const persona of Object.values(power?.persona_descriptions ?? {})) {
        if (persona?.lorebook === previous) persona.lorebook = next;
    }
    if (JSON.stringify(settings) !== before) saveSettings(user, settings);
}

router.post('/rename', (c) => {
    const { name, newName, data } = getBody<'POST /api/worldinfo/rename'>(c);
    const user = getUser(c);
    const { directories } = user;
    if (
        !name ||
        !newName ||
        sanitize(newName) !== newName ||
        [name, newName].some((value) => sanitize(value + '.json') !== value + '.json')
    )
        return sendStatus(c, 400);

    const source = path.join(directories.worlds, name + '.json');
    const destination = path.join(directories.worlds, newName + '.json');
    if (fs.existsSync(destination) || !isDeepStrictEqual(readJsonFile(source), data)) return sendStatus(c, 409);

    // Keep the original until every reference has a working destination. If a
    // write fails partway through, links to both names still resolve.
    fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
    retargetCharacterLore(directories.characters, name, newName);
    retargetChatLore(directories, name, newName);
    retargetSettings(user, name, newName);
    removeJsonFile(source);
    return send(c, { ok: true });
});

router.post('/edit', (c) => {
    const body = getBody<'POST /api/worldinfo/edit'>(c);
    const { directories } = getUser(c);
    if (!body.name) {
        return send(c, 'World file must have a name', 400);
    }

    const filename = sanitize(`${body.name}.json`);
    const pathToFile = path.join(directories.worlds, filename);

    replaceJsonFile(pathToFile, body.data);

    return send(c, { ok: true });
});
