import fs from 'node:fs';
import path from 'node:path';

import _ from 'lodash';
import { sync as writeFileAtomicSync } from 'write-file-atomic';
import bytes from 'bytes';

import { keepVoiceMigration } from './secrets.ts';
import { SETTINGS_FILE } from '../constants.ts';
import { getConfigValue, tryParse } from '../util.ts';
import { backupUserSettings, getSettingsBackupFilePrefix, listSnapshots } from '../settings-snapshots.ts';
import { getAllUserHandles, getUserDirectories } from '../users.ts';
import { validateFileName } from '../middleware/validateFileName.ts';
import { type Context, type Visitor, createRouter, getUser, send, sendJson, sendStatus } from '../routing.ts';
import { listJsonFiles, readJsonFiles, replaceJsonFile } from '../json-files.ts';
import { getBody } from '../request-body.ts';

const ENABLE_EXTENSIONS = getConfigValue('extensions.enabled', true, 'boolean');
const ENABLE_ACCOUNTS = getConfigValue('enableUserAccounts', false, 'boolean');
const ENABLE_REQUEST_COMPRESSION = getConfigValue('performance.requestCompression.enabled', true, 'boolean');
const REQUEST_COMPRESSION_MIN = bytes.parse(getConfigValue('performance.requestCompression.minPayloadSize', '256kb'));
const REQUEST_COMPRESSION_MAX = bytes.parse(getConfigValue('performance.requestCompression.maxPayloadSize', '8mb'));
const REQUEST_COMPRESSION_TIMEOUT = getConfigValue('performance.requestCompression.timeout', 4000, 'number');

// 10 minutes
const AUTOSAVE_INTERVAL = 10 * 60 * 1000;

const AUTOSAVE_FUNCTIONS = new Map<string, () => void>();

/** Throttle settings backups independently for each user. */
function triggerAutoSave(handle: string) {
    let save = AUTOSAVE_FUNCTIONS.get(handle);
    if (!save) {
        save = _.throttle(() => backupUserSettings(getUserDirectories(handle), handle, true), AUTOSAVE_INTERVAL);
        AUTOSAVE_FUNCTIONS.set(handle, save);
    }
    save();
}

function readSettingsList(directory: string) {
    const files = listJsonFiles(directory).sort();
    return Array.from(readJsonFiles(directory, files), ({ value }) => value);
}

function byName(a: string, b: string) {
    return a.localeCompare(b);
}

/** Back up each user's settings at startup. */
export async function init() {
    try {
        const userHandles = await getAllUserHandles();

        for (const handle of userHandles) {
            backupUserSettings(getUserDirectories(handle), handle, true);
        }
    } catch (err) {
        console.error('Could not backup settings file', err);
    }
}

export const router = createRouter();

export function saveSettings(user: Visitor, settings: unknown) {
    replaceJsonFile(path.join(user.directories.root, SETTINGS_FILE), settings);
    triggerAutoSave(user.profile.handle);
}

router.post('/save', (c) => {
    try {
        const user = getUser(c);
        const settings = getBody<'POST /api/settings/save'>(c);
        keepVoiceMigration(user.directories, settings);
        saveSettings(user, settings);
        return send(c, { result: 'ok' });
    } catch (err) {
        console.error(err);
        return sendStatus(c, 500);
    }
});

router.post('/get', (c) => {
    const { directories } = getUser(c);
    let settings;
    try {
        const pathToSettings = path.join(directories.root, SETTINGS_FILE);
        settings = fs.readFileSync(pathToSettings, 'utf8');
    } catch {
        return sendStatus(c, 500);
    }

    const presets = listJsonFiles(directories.openAI_Settings).sort(byName);
    const openai_settings: string[] = [];
    const openai_setting_names: string[] = [];
    const warn = (file: string) => console.warn(`${file} is not a valid JSON`);
    for (const { file, text } of readJsonFiles(directories.openAI_Settings, presets, warn)) {
        openai_settings.push(text);
        openai_setting_names.push(path.parse(file).name);
    }

    const world_names = listJsonFiles(directories.worlds, { ignoreCase: true })
        .sort(byName)
        .map((file) => path.parse(file).name);

    return send(c, {
        settings,
        world_names,
        openai_settings,
        openai_setting_names,
        themes: readSettingsList(directories.themes),
        quickReplyPresets: readSettingsList(directories.quickreplies),
        reasoning: readSettingsList(directories.reasoning),
        enable_extensions: ENABLE_EXTENSIONS,
        enable_accounts: ENABLE_ACCOUNTS,
        request_compression: {
            enabled: ENABLE_REQUEST_COMPRESSION,
            minPayloadSize: REQUEST_COMPRESSION_MIN || 0,
            maxPayloadSize: REQUEST_COMPRESSION_MAX || 0,
            timeout: REQUEST_COMPRESSION_TIMEOUT || 0,
        },
    });
});

router.post('/get-snapshots', (c) => {
    try {
        const { directories, profile } = getUser(c);
        return sendJson(c, listSnapshots(directories.backups, profile.handle));
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});

/**
 * Finds the snapshot that a request names.
 * @returns The path of the snapshot, or the answer that refuses the request
 */
function getSnapshotPath(c: Context): string | Response {
    const { directories, profile } = getUser(c);
    const name = getBody<'POST /api/settings/load-snapshot' | 'POST /api/settings/restore-snapshot'>(c).name;

    if (!name || !name.startsWith(getSettingsBackupFilePrefix(profile.handle))) {
        return send(c, { error: 'Invalid snapshot name' }, 400);
    }

    const snapshotPath = path.join(directories.backups, name);

    if (!fs.existsSync(snapshotPath)) {
        return sendStatus(c, 404);
    }

    return snapshotPath;
}

router.post('/load-snapshot', validateFileName('name'), (c) => {
    try {
        const snapshotPath = getSnapshotPath(c);
        if (typeof snapshotPath !== 'string') {
            return snapshotPath;
        }

        return send(c, fs.readFileSync(snapshotPath, 'utf8'));
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});

router.post('/make-snapshot', (c) => {
    try {
        const { directories, profile } = getUser(c);
        backupUserSettings(directories, profile.handle, false);
        return sendStatus(c, 204);
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});

router.post('/restore-snapshot', validateFileName('name'), (c) => {
    try {
        const snapshotPath = getSnapshotPath(c);
        if (typeof snapshotPath !== 'string') {
            return snapshotPath;
        }

        // Check the snapshot before it replaces the live settings, so that a damaged one leaves them as they were.
        if (!fs.statSync(snapshotPath).isFile()) {
            return send(c, { error: 'The snapshot is not a file' }, 400);
        }
        const snapshot = fs.readFileSync(snapshotPath, 'utf8').replace(/^\uFEFF/, '');
        if (!_.isPlainObject(tryParse(snapshot))) {
            return send(c, { error: 'The snapshot is not a valid settings file.' }, 400);
        }

        writeFileAtomicSync(path.join(getUser(c).directories.root, SETTINGS_FILE), snapshot);
        return sendStatus(c, 204);
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});
