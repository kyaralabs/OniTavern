import fs from 'node:fs';
import path from 'node:path';

import _ from 'lodash';
import { sync as writeFileAtomicSync } from 'write-file-atomic';
import bytes from 'bytes';

import { SETTINGS_FILE } from '../constants.js';
import { getConfigValue } from '../util.js';
import { backupUserSettings, getSettingsBackupFilePrefix, listSnapshots } from '../settings-snapshots.js';
import { getAllUserHandles, getUserDirectories } from '../users.js';
import { validateFileName } from '../middleware/validateFileName.js';
import { createRouter, getBody, getUser, send, sendJson, sendStatus } from '../routing.js';

const ENABLE_EXTENSIONS = !!getConfigValue('extensions.enabled', true, 'boolean');
const ENABLE_ACCOUNTS = !!getConfigValue('enableUserAccounts', false, 'boolean');
const ENABLE_REQUEST_COMPRESSION = !!getConfigValue('performance.requestCompression.enabled', false, 'boolean');
const REQUEST_COMPRESSION_MIN = bytes.parse(getConfigValue('performance.requestCompression.minPayloadSize', '256kb'));
const REQUEST_COMPRESSION_MAX = bytes.parse(getConfigValue('performance.requestCompression.maxPayloadSize', '8mb'));
const REQUEST_COMPRESSION_TIMEOUT = Number(getConfigValue('performance.requestCompression.timeout', 3000, 'number'));

// 10 minutes
const AUTOSAVE_INTERVAL = 10 * 60 * 1000;

/**
 * Map of functions to trigger settings autosave for a user.
 * @type {Map<string, function>}
 */
const AUTOSAVE_FUNCTIONS = new Map();

/**
 * Triggers autosave for a user every 10 minutes.
 * @param {string} handle User handle
 * @returns {void}
 */
function triggerAutoSave(handle) {
    if (!AUTOSAVE_FUNCTIONS.has(handle)) {
        const throttledAutoSave = _.throttle(
            () => backupUserSettings(getUserDirectories(handle), handle, true),
            AUTOSAVE_INTERVAL,
        );
        AUTOSAVE_FUNCTIONS.set(handle, throttledAutoSave);
    }

    const functionToCall = AUTOSAVE_FUNCTIONS.get(handle);
    if (functionToCall && typeof functionToCall === 'function') {
        functionToCall();
    }
}

/**
 * Reads and parses files from a directory.
 * @param {string} directoryPath Path to the directory
 * @returns {Array} Parsed files
 */
function readAndParseFromDirectory(directoryPath) {
    const files = fs
        .readdirSync(directoryPath)
        .filter((x) => path.extname(x) === '.json')
        .sort();

    const parsedFiles = [];

    files.forEach((item) => {
        try {
            const file = fs.readFileSync(path.join(directoryPath, item), 'utf-8');
            parsedFiles.push(JSON.parse(file));
        } catch {
            // skip
        }
    });

    return parsedFiles;
}

/** @param {string} directoryPath Folder of the OpenAI presets */
function readPresetsFromDirectory(directoryPath) {
    const files = fs
        .readdirSync(directoryPath)
        .sort((a, b) => a.localeCompare(b))
        .filter((x) => path.extname(x) === '.json');
    const fileContents = [];
    const fileNames = [];

    files.forEach((item) => {
        try {
            const file = fs.readFileSync(path.join(directoryPath, item), 'utf8');
            JSON.parse(file);
            fileContents.push(file);
            fileNames.push(path.parse(item).name);
        } catch {
            // skip
            console.warn(`${item} is not a valid JSON`);
        }
    });

    return { fileContents, fileNames };
}

async function backupSettings() {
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

router.post('/save', (c) => {
    try {
        const user = getUser(c);
        const pathToSettings = path.join(user.directories.root, SETTINGS_FILE);
        writeFileAtomicSync(pathToSettings, JSON.stringify(getBody(c), null, 4), 'utf8');
        triggerAutoSave(user.profile.handle);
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

    const { fileContents: openai_settings, fileNames: openai_setting_names } = readPresetsFromDirectory(
        directories.openAI_Settings,
    );

    const worldFiles = fs
        .readdirSync(directories.worlds)
        .filter((file) => path.extname(file).toLowerCase() === '.json')
        .sort((a, b) => a.localeCompare(b));
    const world_names = worldFiles.map((item) => path.parse(item).name);

    const themes = readAndParseFromDirectory(directories.themes);
    const movingUIPresets = readAndParseFromDirectory(directories.movingUI);
    const quickReplyPresets = readAndParseFromDirectory(directories.quickreplies);

    const reasoning = readAndParseFromDirectory(directories.reasoning);

    return send(c, {
        settings,
        world_names,
        openai_settings,
        openai_setting_names,
        themes,
        movingUIPresets,
        quickReplyPresets,
        reasoning,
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
 * @param {import('../routing.js').Context} c
 * @returns {string | Response} The path of the snapshot, or the answer that refuses the request
 */
function getSnapshotPath(c) {
    const { directories, profile } = getUser(c);
    const name = getBody(c).name;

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
        const snapshot = fs.readFileSync(snapshotPath);
        try {
            JSON.parse(snapshot.toString('utf8'));
        } catch {
            return send(c, { error: 'The snapshot is not valid JSON' }, 400);
        }

        writeFileAtomicSync(path.join(getUser(c).directories.root, SETTINGS_FILE), snapshot);
        return sendStatus(c, 204);
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});

/**
 * Initializes the settings endpoint
 */
export async function init() {
    await backupSettings();
}
