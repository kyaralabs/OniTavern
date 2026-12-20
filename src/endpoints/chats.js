import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import process from 'node:process';

import sanitize from 'sanitize-filename';
import { sync as writeFileAtomicSync } from 'write-file-atomic';
import _ from 'lodash';

import { validateFileName } from '../middleware/validateFileName.ts';
import { createRouter, getBody, getUpload, getUser, send, sendJson, sendStatus } from '../routing.js';
import {
    getConfigValue,
    humanizedDateTime,
    tryParse,
    generateTimestamp,
    removeOldBackups,
    formatBytes,
    tryWriteFileSync,
    tryReadFileSync,
    tryDeleteFile,
    readFirstLine,
    isPathUnderParent,
} from '../util.ts';

const isBackupEnabled = !!getConfigValue('backups.chat.enabled', true, 'boolean');
const maxTotalChatBackups = Number(getConfigValue('backups.chat.maxTotalBackups', -1, 'number'));
const throttleInterval = Number(getConfigValue('backups.chat.throttleInterval', 10_000, 'number'));
const checkIntegrity = !!getConfigValue('backups.chat.checkIntegrity', true, 'boolean');

export const CHAT_BACKUPS_PREFIX = 'chat_';

/**
 * Builds a stable filename key for a chat's backups.
 * Non-ASCII characters are replaced with underscores, so names such as CJK ones
 * would all collapse to the same key and share one backup quota. A short hash of
 * the raw name keeps those keys distinct while ASCII names stay unchanged (#5780).
 * @param {string} name The name of the chat.
 * @returns {string} Sanitized filename key for the backup files.
 */
export function getBackupKey(name) {
    const sanitized = sanitize(name)
        .replace(/[^a-z0-9]/gi, '_')
        .toLowerCase();
    if (/[^\x20-\x7E]/.test(name)) {
        const hash = crypto.createHash('sha256').update(name).digest('hex').slice(0, 8);
        return `${sanitized}_${hash}`;
    }
    return sanitized;
}

/**
 * Saves a chat to the backups directory.
 * @param {string} directory The user's backup directory.
 * @param {string} name The name of the chat.
 * @param {string} data The serialized chat to save.
 * @param {string} backupPrefix The file prefix. Typically CHAT_BACKUPS_PREFIX.
 * @returns
 */
function backupChat(directory, name, data, backupPrefix = CHAT_BACKUPS_PREFIX) {
    try {
        if (!isBackupEnabled) {
            return;
        }
        if (!fs.existsSync(directory)) {
            console.error(`The chat couldn't be backed up because no directory exists at ${directory}!`);
        }
        name = getBackupKey(name);

        const backupFile = path.join(directory, `${backupPrefix}${name}_${generateTimestamp()}.jsonl`);

        tryWriteFileSync(backupFile, data);
        removeOldBackups(directory, `${backupPrefix}${name}_`);
        if (isNaN(maxTotalChatBackups) || maxTotalChatBackups < 0) {
            return;
        }
        removeOldBackups(directory, backupPrefix, maxTotalChatBackups);
    } catch (err) {
        console.error(`Could not backup chat for ${name}`, err);
    }
}

/**
 * @type {Map<string, import('lodash').DebouncedFunc<typeof backupChat>>}
 */
const backupFunctions = new Map();

/**
 * Gets a backup function for a user and chat.
 * Throttling is keyed per user and chat so that rapid saves in one chat cannot
 * swallow the throttled backup of another chat saved in the same window.
 * @param {string} handle User handle
 * @param {string} name The name of the chat, as passed to backupChat
 * @returns {typeof backupChat} Backup function
 */
function getBackupFunction(handle, name) {
    const key = `${handle} ${name}`;
    if (!backupFunctions.has(key)) {
        backupFunctions.set(key, _.throttle(backupChat, throttleInterval, { leading: true, trailing: true }));
    }
    return backupFunctions.get(key) || (() => {});
}

/**
 * Gets a preview message from a chat message string.
 * @param {string} [lastMessage] - The message to truncate
 * @returns {string} A truncated preview of the last message or empty string if no messages
 */
function getPreviewMessage(lastMessage) {
    const strlen = 400;

    if (!lastMessage) {
        return '';
    }

    return lastMessage.length > strlen ? '...' + lastMessage.substring(lastMessage.length - strlen) : lastMessage;
}

process.on('exit', () => {
    for (const func of backupFunctions.values()) {
        func.flush();
    }
});

/**
 * Imports a chat from Ooba's format.
 * @param {string} userName User name
 * @param {string} characterName Character name
 * @param {object} jsonData JSON data
 * @returns {string} Chat data
 */
function importOobaChat(userName, characterName, jsonData) {
    /** @type {object[]} */
    const chat = [
        {
            chat_metadata: {},
            user_name: 'unused',
            character_name: 'unused',
        },
    ];

    for (const arr of jsonData.data_visible) {
        if (arr[0]) {
            const userMessage = {
                name: userName,
                is_user: true,
                send_date: new Date().toISOString(),
                mes: arr[0],
                extra: {},
            };
            chat.push(userMessage);
        }
        if (arr[1]) {
            const charMessage = {
                name: characterName,
                is_user: false,
                send_date: new Date().toISOString(),
                mes: arr[1],
                extra: {},
            };
            chat.push(charMessage);
        }
    }

    return chat.map((obj) => JSON.stringify(obj)).join('\n');
}

/**
 * Imports a chat from Agnai's format.
 * @param {string} userName User name
 * @param {string} characterName Character name
 * @param {object} jsonData Chat data
 * @returns {string} Chat data
 */
function importAgnaiChat(userName, characterName, jsonData) {
    /** @type {object[]} */
    const chat = [
        {
            chat_metadata: {},
            user_name: 'unused',
            character_name: 'unused',
        },
    ];

    for (const message of jsonData.messages) {
        const isUser = !!message.userId;
        chat.push({
            name: isUser ? userName : characterName,
            is_user: isUser,
            send_date: new Date().toISOString(),
            mes: message.msg,
            extra: {},
        });
    }

    return chat.map((obj) => JSON.stringify(obj)).join('\n');
}

/**
 * Imports a chat from CAI Tools format.
 * @param {string} userName User name
 * @param {string} characterName Character name
 * @param {object} jsonData JSON data
 * @returns {string[]} Converted data
 */
function importCAIChat(userName, characterName, jsonData) {
    const header = JSON.stringify({ chat_metadata: {}, user_name: 'unused', character_name: 'unused' });
    return (jsonData.histories.histories ?? []).map((history) => {
        const lines = [header];
        if (!Array.isArray(history.msgs)) throw new Error('Missing CAI Tools messages');
        for (const msg of history.msgs) {
            const isUser = msg.src?.is_human;
            if (typeof isUser !== 'boolean' || typeof msg.text !== 'string') {
                throw new Error('Invalid CAI Tools speaker or message');
            }
            lines.push(
                JSON.stringify({
                    name: isUser ? userName : characterName,
                    is_user: isUser,
                    send_date: new Date().toISOString(),
                    mes: msg.text,
                    extra: {},
                }),
            );
        }
        return lines.join('\n');
    });
}

/**
 * Imports a chat from Kobold Lite format.
 * @param {string} _userName User name
 * @param {string} _characterName Character name
 * @param {object} data JSON data
 * @returns {string} Chat data
 */
function importKoboldLiteChat(_userName, _characterName, data) {
    const inputToken = '{{[INPUT]}}';
    const outputToken = '{{[OUTPUT]}}';

    /** @type {function(string): object} */
    function processKoboldMessage(msg) {
        const isUser = msg.includes(inputToken);
        return {
            name: isUser ? userName : characterName,
            is_user: isUser,
            mes: msg.replaceAll(inputToken, '').replaceAll(outputToken, '').trim(),
            send_date: new Date().toISOString(),
            extra: {},
        };
    }

    // Create the header
    const userName = String(data.savedsettings.chatname);
    const characterName = String(data.savedsettings.chatopponent).split('||$||')[0];
    const header = {
        chat_metadata: {},
        user_name: 'unused',
        character_name: 'unused',
    };
    // Format messages
    const formattedMessages = data.actions.map(processKoboldMessage);
    // Add prompt if available
    if (data.prompt) {
        formattedMessages.unshift(processKoboldMessage(data.prompt));
    }
    // Combine header and messages
    const chatData = [header, ...formattedMessages];
    return chatData.map((obj) => JSON.stringify(obj)).join('\n');
}

/**
 * Flattens `msg` and `swipes` data from Chub Chat format.
 * Only changes enough to make it compatible with the standard chat serialization format.
 * @param {string} userName User name
 * @param {string} characterName Character name
 * @param {string[]} lines serialised JSONL data
 * @returns {string} Converted data
 */
function flattenChubChat(userName, characterName, lines) {
    function flattenSwipe(swipe) {
        return swipe.message ? swipe.message : swipe;
    }

    function convert(line) {
        /** @type {{mes?: string | {message: string}, swipes?: unknown[]} | undefined} */
        const lineData = tryParse(line);
        if (!lineData) return line;

        if (lineData.mes && typeof lineData.mes === 'object' && lineData.mes.message) {
            lineData.mes = lineData.mes.message;
        }

        if (Array.isArray(lineData.swipes)) {
            lineData.swipes = lineData.swipes.map(flattenSwipe);
        }

        return JSON.stringify(lineData);
    }

    return (lines ?? []).map(convert).join('\n');
}

/**
 * Imports a chat from RisuAI format.
 * @param {string} userName User name
 * @param {string} characterName Character name
 * @param {object} jsonData Imported chat data
 * @returns {string} Chat data
 */
function importRisuChat(userName, characterName, jsonData) {
    /** @type {object[]} */
    const chat = [
        {
            chat_metadata: {},
            user_name: 'unused',
            character_name: 'unused',
        },
    ];

    for (const message of jsonData.data.message) {
        const isUser = message.role === 'user';
        chat.push({
            name: message.name ?? (isUser ? userName : characterName),
            is_user: isUser,
            send_date: new Date(Number(message.time ?? Date.now())).toISOString(),
            mes: message.data ?? '',
            extra: {},
        });
    }

    return chat.map((obj) => JSON.stringify(obj)).join('\n');
}

/**
 * Checks if the chat being saved has the same integrity as the one being loaded.
 * @param {string} filePath Path to the chat file
 * @param {string} integritySlug Integrity slug
 * @returns {Promise<boolean>} Whether the chat is intact
 */
async function checkChatIntegrity(filePath, integritySlug) {
    // If the chat file doesn't exist, assume it's intact
    if (!fs.existsSync(filePath)) {
        return true;
    }

    // If the chat file is empty, there is nothing that could be lost by overwriting it
    if (fs.statSync(filePath).size === 0) {
        return true;
    }

    // Parse the first line of the chat file as JSON. Strip a UTF-8 BOM an external editor may have added.
    const firstLine = await readFirstLine(filePath);
    /** @type {{chat_metadata?: {integrity?: string}} | undefined} */
    const jsonData = tryParse(String(firstLine ?? '').replace(/^\uFEFF/, ''));

    // If the first line of a non-empty file is not a JSON object, the file may be corrupted or truncated.
    // Fail the check so the client asks for an explicit overwrite confirmation instead of silently losing data.
    if (typeof jsonData !== 'object' || jsonData === null || Array.isArray(jsonData)) {
        console.warn(
            `File "${filePath}" is not empty, but its first line could not be parsed as a chat header. Overwriting it requires an explicit confirmation.`,
        );
        return false;
    }

    const chatIntegrity = jsonData?.chat_metadata?.integrity;

    // If the chat has no integrity metadata, assume it's intact (legacy chats created before integrity checks existed)
    if (!chatIntegrity) {
        console.debug(
            `File "${filePath}" does not have integrity metadata matching "${integritySlug}". The integrity validation has been skipped.`,
        );
        return true;
    }

    // Check if the integrity matches
    return chatIntegrity === integritySlug;
}

/**
 * @typedef {Object} ChatInfo
 * @property {string} [file_id] - The name of the chat file (without extension)
 * @property {string} [file_name] - The name of the chat file (with extension)
 * @property {string} [file_size] - The size of the chat file in a human-readable format
 * @property {number} [chat_items] - The number of chat items in the file
 * @property {string} [mes] - The last message in the chat
 * @property {number|string} [last_mes] - The timestamp of the last message
 * @property {object} [chat_metadata] - Additional chat metadata
 * @property {boolean} [match] - Whether the chat matches the search criteria
 */

/**
 * Reads the information from a chat file.
 * @param {string} pathToFile - Path to the chat file
 * @param {object} additionalData - Additional data to include in the result
 * @param {boolean} withMetadata - Whether to read chat metadata
 * @param {ChatMatchFunction|null} matcher - Optional function to match messages
 * @returns {Promise<ChatInfo>}
 *
 * @typedef {(textArray: string[]) => boolean} ChatMatchFunction
 */
export async function getChatInfo(pathToFile, additionalData = {}, withMetadata = false, matcher = null) {
    const parsedPath = path.parse(pathToFile);
    const hasMatcher = typeof matcher === 'function';

    // A chat that is deleted while a scan is running is not an error: treat it like a corrupted chat and move on.
    const chatVanished = () => {
        console.warn('Chat file was deleted while it was being scanned:', pathToFile);
        return { match: false };
    };

    let stats;
    try {
        stats = await fs.promises.stat(pathToFile);
    } catch (error) {
        if (error.code === 'ENOENT') {
            return chatVanished();
        }
        throw error;
    }

    const chatData = {
        match: false,
        file_id: parsedPath.name,
        file_name: parsedPath.base,
        file_size: formatBytes(stats.size),
        chat_items: 0,
        mes: '[The chat is empty]',
        last_mes: stats.mtimeMs,
        ...additionalData,
    };

    if (stats.size === 0) {
        return chatData;
    }

    return new Promise((res, rej) => {
        const fileStream = fs.createReadStream(pathToFile);

        // The file can still disappear between the stat above and the stream opening
        fileStream.on('error', (/** @type {NodeJS.ErrnoException} */ error) => {
            if (error.code === 'ENOENT') {
                res(chatVanished());
                return;
            }
            rej(error);
        });

        const rl = readline.createInterface({
            input: fileStream,
            crlfDelay: Infinity,
        });

        // readline re-emits input stream errors; without a listener the emit throws
        rl.on('error', (/** @type {NodeJS.ErrnoException} */ error) => {
            if (error.code === 'ENOENT') {
                res(chatVanished());
                return;
            }
            rej(error);
        });

        let lastLine;
        let itemCounter = 0;
        let hasAnyMatch = false;
        let matchBuffer = [];
        rl.on('line', (line) => {
            if (withMetadata && itemCounter === 0) {
                /** @type {{chat_metadata?: object} | undefined} */
                const jsonData = tryParse(line);
                if (jsonData && _.isObjectLike(jsonData.chat_metadata)) {
                    chatData.chat_metadata = jsonData.chat_metadata;
                }
            }
            // Skip matching if any match was already found
            if (hasMatcher && !hasAnyMatch && itemCounter > 0) {
                /** @type {{mes?: string} | undefined} */
                const jsonData = tryParse(line);
                if (jsonData) {
                    matchBuffer.push(jsonData.mes || '');
                    if (matcher(matchBuffer)) {
                        hasAnyMatch = true;
                        matchBuffer = [];
                    }
                }
            }
            itemCounter++;
            lastLine = line;
        });
        rl.on('close', () => {
            if (lastLine) {
                /** @type {{name?: string, character_name?: string, chat_metadata?: object, mes?: string, send_date?: string | number} | undefined} */
                const jsonData = tryParse(lastLine);
                if (jsonData && (jsonData.name || jsonData.character_name || jsonData.chat_metadata)) {
                    chatData.chat_items = itemCounter - 1;
                    chatData.mes = jsonData.mes || '[The message is empty]';
                    chatData.last_mes = jsonData.send_date || new Date(Math.round(stats.mtimeMs)).toISOString();
                    chatData.match = hasMatcher ? hasAnyMatch : true;

                    res(chatData);
                } else {
                    // The last line is unparseable or lacks known fields (e.g. a truncated write or an external edit).
                    // Resolve a degraded preview from the stat data instead of hiding an otherwise intact chat
                    // from the chat list, search and recents.
                    console.warn('Found an invalid or corrupted last line in a chat file:', pathToFile);
                    // Exclude both the metadata line and the unreadable trailing line.
                    chatData.chat_items = Math.max(itemCounter - 2, 0);
                    chatData.mes = '[The message is empty]';
                    chatData.match = hasMatcher ? hasAnyMatch : true;
                    res(chatData);
                }
            } else {
                // The file was truncated after the stat reported a non-zero size; treat it like an empty chat
                res(chatData);
            }
        });
    });
}

export const router = createRouter();
const validateAvatarUrl = validateFileName('avatar_url');

// https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Error
class IntegrityMismatchError extends Error {
    constructor(...params) {
        // Pass remaining arguments (including vendor specific ones) to parent constructor
        super(...params);
        // Maintains proper stack trace for where our error was thrown (non-standard)
        if (Error.captureStackTrace) {
            Error.captureStackTrace(this, IntegrityMismatchError);
        }
        this.date = new Date();
    }
}

/**
 * Tries to save the chat data to a file, performing an integrity check if required.
 * @param {Array} chatData The chat array to save.
 * @param {string} filePath Target file path for the data.
 * @param {boolean} skipIntegrityCheck If undefined, the chat's integrity will not be checked.
 * @param {string} handle The users handle, passed to getBackupFunction.
 * @param {string} cardName Passed to backupChat.
 * @param {string} backupDirectory Passed to backupChat.
 */
export async function trySaveChat(chatData, filePath, skipIntegrityCheck = false, handle, cardName, backupDirectory) {
    const jsonlData = chatData?.map((m) => JSON.stringify(m)).join('\n');

    const doIntegrityCheck = checkIntegrity && !skipIntegrityCheck;
    const chatIntegritySlug = doIntegrityCheck ? chatData?.[0]?.chat_metadata?.integrity : undefined;

    if (chatIntegritySlug && !(await checkChatIntegrity(filePath, chatIntegritySlug))) {
        throw new IntegrityMismatchError(
            `Chat integrity check failed for "${filePath}". The expected integrity slug was "${chatIntegritySlug}".`,
        );
    }
    tryWriteFileSync(filePath, jsonlData);
    getBackupFunction(handle, cardName)(backupDirectory, cardName, jsonlData);
}

/** @param {import('../routing.js').Context} c */
function groupChatFile(c) {
    const id = getBody(c)?.id;
    return id ? path.join(getUser(c).directories.groupChats, sanitize(`${id}.jsonl`)) : null;
}

/**
 * @param {import('../routing.js').Context} c
 * @param {boolean} group Whether the route saves a group chat
 */
async function saveChat(c, group) {
    try {
        const body = getBody(c);
        const { directories, profile } = getUser(c);
        const name = group ? String(body?.id) : String(body.avatar_url).replace('.png', '');
        const file = group
            ? groupChatFile(c)
            : path.join(directories.chats, name, sanitize(`${String(body.file_name)}.jsonl`));
        if (!file || (!group && !isPathUnderParent(directories.chats, file))) {
            return sendStatus(c, 400);
        }
        if (!Array.isArray(body.chat)) {
            return send(c, { error: "The request's body.chat is not an array." }, 400);
        }

        await trySaveChat(body.chat, file, body.force, profile.handle, name, directories.backups);
        return send(c, { ok: true });
    } catch (error) {
        if (error instanceof IntegrityMismatchError) {
            console.error(error.message);
            return send(c, { error: 'integrity' }, 400);
        }
        console.error(error);
        return send(c, { error: 'An error has occurred, see the console logs for more information.' }, 500);
    }
}

router.post('/save', validateAvatarUrl, (c) => saveChat(c, false));

/**
 * Gets the chat as an object.
 * @param {string} chatFilePath The full chat file path.
 * @returns {Array} If the chatFilePath cannot be read, this will return [].
 */
export function getChatData(chatFilePath) {
    let chatData = [];

    const chatJSON = tryReadFileSync(chatFilePath) ?? '';
    if (chatJSON.length > 0) {
        const lines = chatJSON.split('\n');
        // Iterate through the array of strings and parse each line as JSON
        chatData = lines.map((line) => tryParse(line)).filter((x) => x);
    } else {
        console.warn(`File not found: ${chatFilePath}. The chat does not exist or is empty.`);
    }

    return chatData;
}

router.post('/get', validateAvatarUrl, (c) => {
    try {
        const body = getBody(c);
        const { directories } = getUser(c);
        const dirName = String(body.avatar_url).replace('.png', '');
        const directoryPath = path.join(directories.chats, dirName);
        if (!isPathUnderParent(directories.chats, directoryPath)) {
            return sendStatus(c, 400);
        }
        if (!fs.existsSync(directoryPath)) {
            fs.mkdirSync(directoryPath);
            return send(c, {});
        }

        if (!body.file_name) {
            return send(c, {});
        }

        const chatFileName = `${String(body.file_name)}.jsonl`;
        const chatFilePath = path.join(directoryPath, sanitize(chatFileName));

        return send(c, getChatData(chatFilePath));
    } catch (error) {
        console.error(error);
        return send(c, {});
    }
});

router.post('/rename', validateAvatarUrl, (c) => {
    try {
        const body = getBody(c);
        const { directories } = getUser(c);
        if (!body?.original_file || !body.renamed_file) {
            return sendStatus(c, 400);
        }

        const pathToFolder = body.is_group
            ? directories.groupChats
            : path.join(directories.chats, String(body.avatar_url).replace('.png', ''));
        if (!body.is_group && !isPathUnderParent(directories.chats, pathToFolder)) {
            return sendStatus(c, 400);
        }
        const pathToOriginalFile = path.join(pathToFolder, sanitize(body.original_file));
        const pathToRenamedFile = path.join(pathToFolder, sanitize(body.renamed_file));
        const sanitizedFileName = path.parse(pathToRenamedFile).name;
        console.debug('Old chat name', pathToOriginalFile);
        console.debug('New chat name', pathToRenamedFile);

        if (!fs.existsSync(pathToOriginalFile) || fs.existsSync(pathToRenamedFile)) {
            console.error('Either Source or Destination files are not available');
            return send(c, { error: true }, 400);
        }

        fs.copyFileSync(pathToOriginalFile, pathToRenamedFile);
        fs.unlinkSync(pathToOriginalFile);
        console.info('Successfully renamed chat file.');
        return send(c, { ok: true, sanitizedFileName });
    } catch (error) {
        console.error('Error renaming chat file:', error);
        return send(c, { error: true }, 500);
    }
});

router.post('/delete', validateAvatarUrl, (c) => {
    try {
        const body = getBody(c);
        const { directories } = getUser(c);
        const dirName = String(body.avatar_url).replace('.png', '');
        const chatFileName = path.extname(body.chatfile) ? body.chatfile : `${body.chatfile}.jsonl`;
        const chatFilePath = path.join(directories.chats, dirName, sanitize(chatFileName));
        if (!isPathUnderParent(directories.chats, chatFilePath)) {
            return sendStatus(c, 400);
        }
        if (tryDeleteFile(chatFilePath)) {
            return send(c, { ok: true });
        }
        console.error('The chat file was not deleted.');
        return sendStatus(c, 400);
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});

/**
 * @param {string} filename
 * @returns {Promise<string|null>} The entire transcript, or null if a record cannot be printed.
 */
async function exportChatAsText(filename) {
    const input = fs.createReadStream(filename);
    try {
        const lines = readline.createInterface({ input, crlfDelay: Infinity });
        let result = '';
        for await (const line of lines) {
            try {
                const { is_system, name, mes, extra } = JSON.parse(line);
                if (is_system || !mes) continue;
                const message = (extra?.display_text || mes).replace(/\r\n/g, '\n');
                result += `${name}: ${message}\n\n`;
            } catch {
                return null;
            }
        }
        return result;
    } finally {
        input.destroy();
    }
}

router.post('/export', validateAvatarUrl, async (c) => {
    const body = getBody(c);
    const { directories } = getUser(c);
    if (!body.file || (!body.avatar_url && body.is_group === false)) {
        return sendStatus(c, 400);
    }
    const pathToFolder = body.is_group
        ? directories.groupChats
        : path.join(directories.chats, String(body.avatar_url).replace('.png', ''));
    const filename = path.join(pathToFolder, sanitize(body.file));
    if (!body.is_group && !isPathUnderParent(directories.chats, filename)) {
        return sendStatus(c, 400);
    }
    const exportfilename = body.exportfilename;
    if (!fs.existsSync(filename)) {
        const errorMessage = {
            message: `Could not find JSONL file to export. Source chat file: ${filename}.`,
        };
        console.error(errorMessage.message);
        return sendJson(c, errorMessage, 404);
    }
    try {
        const result = body.format === 'jsonl' ? fs.readFileSync(filename, 'utf8') : await exportChatAsText(filename);
        if (result === null) {
            return sendJson(
                c,
                {
                    message: 'A chat record could not be read as text. Export as JSONL to keep the original file.',
                },
                400,
            );
        }
        console.info(`Chat exported as ${exportfilename}`);
        return sendJson(c, { message: `Chat saved to ${exportfilename}`, result });
    } catch (err) {
        console.error('Chat export failed.', err);
        return sendJson(c, { message: `Could not read JSONL file to export. Source chat file: ${filename}.` }, 500);
    }
});

/**
 * Keep the timestamp format of imported chats, including the IDs of group chats.
 * Several histories in one upload can arrive in the same millisecond.
 * @param {string} directory
 * @param {(string | {path: string})[]} chats Converted JSONL or the original upload to copy byte for byte
 * @param {string} [characterName] Omitted for group chats
 */
function saveImportedChats(directory, chats, characterName) {
    let time = Date.now();
    return chats.map((chat) => {
        let file;
        do {
            const stamp = humanizedDateTime(time++);
            const name = characterName ? `${characterName} - ${stamp} imported` : stamp;
            file = path.join(directory, name + '.jsonl');
        } while (fs.lstatSync(file, { throwIfNoEntry: false }));

        if (typeof chat === 'string') {
            writeFileAtomicSync(file, chat, 'utf8');
        } else {
            fs.copyFileSync(chat.path, file, fs.constants.COPYFILE_EXCL);
        }
        return path.basename(file);
    });
}

router.post('/group/import', (c) => {
    const upload = getUpload(c);
    if (!upload) return sendStatus(c, 400);

    try {
        const [file] = saveImportedChats(getUser(c).directories.groupChats, [upload]);
        return send(c, { res: path.parse(file).name });
    } catch (error) {
        console.error(error);
        return send(c, { error: true });
    } finally {
        fs.rmSync(upload.path, { force: true });
    }
});

router.post('/import', validateAvatarUrl, (c) => {
    const body = getBody(c);
    const { directories } = getUser(c);
    const upload = getUpload(c);
    if (!body) return sendStatus(c, 400);

    const format = body.file_type;
    if (upload && format !== 'json' && format !== 'jsonl') {
        fs.unlinkSync(upload.path);
        return sendStatus(c, 400);
    }

    const avatarUrl = body.avatar_url.replace('.png', '');
    const characterName = sanitize(body.character_name) || 'Character';
    const userName = sanitize(body.user_name) || 'User';

    if (!upload) {
        return sendStatus(c, 400);
    }

    const directoryPath = path.join(directories.chats, avatarUrl);
    if (!isPathUnderParent(directories.chats, directoryPath)) {
        return sendStatus(c, 400);
    }

    try {
        const data = fs.readFileSync(upload.path, 'utf8');
        /** @type {(string | {path: string})[]} */
        let chats;

        if (format === 'json') {
            const jsonData = JSON.parse(data);

            /** @type {function(string, string, object): string|string[]} */
            let importFunc;

            if (jsonData.savedsettings !== undefined) {
                // Kobold Lite format
                importFunc = importKoboldLiteChat;
            } else if (jsonData.histories !== undefined) {
                // CAI Tools format
                importFunc = importCAIChat;
            } else if (Array.isArray(jsonData.data_visible)) {
                // oobabooga's format
                importFunc = importOobaChat;
            } else if (Array.isArray(jsonData.messages)) {
                // Agnai's format
                importFunc = importAgnaiChat;
            } else if (jsonData.type === 'risuChat') {
                // RisuAI format
                importFunc = importRisuChat;
            } else {
                // Unknown format
                console.error('Incorrect chat format .json');
                return send(c, { error: true });
            }

            const chat = importFunc(userName, characterName, jsonData);
            chats = Array.isArray(chat) ? chat : [chat];
        } else {
            const lines = data.split('\n');
            const header = lines[0];

            const jsonData = JSON.parse(header);

            if (!(
                jsonData.user_name !== undefined ||
                jsonData.name !== undefined ||
                jsonData.chat_metadata !== undefined
            )) {
                console.error('Incorrect chat format .jsonl');
                return send(c, { error: true });
            }

            // Do a tiny bit of work to import Chub Chat data
            // Processing the entire file is so fast that it's not worth checking if it's a Chub chat first
            let flattenedChat = data;
            try {
                // flattening is unlikely to break, but it's not worth failing to
                // import normal chats in an attempt to import a Chub chat
                flattenedChat = flattenChubChat(userName, characterName, lines);
            } catch (error) {
                console.warn('Failed to flatten Chub Chat data: ', error);
            }

            chats = [flattenedChat === data ? upload : flattenedChat];
        }
        const fileNames = saveImportedChats(directoryPath, chats, characterName);
        return send(c, { res: true, fileNames });
    } catch (error) {
        console.error(error);
        return send(c, { error: true });
    } finally {
        fs.rmSync(upload.path, { force: true });
    }
});

router.post('/group/get', (c) => {
    const file = groupChatFile(c);
    return file ? send(c, getChatData(file)) : sendStatus(c, 400);
});

router.post('/group/info', async (c) => {
    try {
        const file = groupChatFile(c);
        return file ? send(c, await getChatInfo(file)) : sendStatus(c, 400);
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});

router.post('/group/delete', (c) => {
    try {
        const file = groupChatFile(c);
        if (!file) return sendStatus(c, 400);
        if (tryDeleteFile(file)) {
            return send(c, { ok: true });
        }
        console.error('The group chat file was not deleted.');
        return sendStatus(c, 400);
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});

router.post('/group/save', (c) => saveChat(c, true));

router.post('/search', validateAvatarUrl, async (c) => {
    try {
        const { directories } = getUser(c);
        const { query, avatar_url, group_id } = getBody(c);

        /** @type {string[]} */
        let chatFiles = [];

        if (group_id) {
            // Find group's chat IDs first
            const groupDir = directories.groups;
            const groupFiles = fs.readdirSync(groupDir).filter((file) => path.extname(file) === '.json');

            let targetGroup;
            for (const groupFile of groupFiles) {
                try {
                    const groupData = JSON.parse(fs.readFileSync(path.join(groupDir, groupFile), 'utf8'));
                    if (groupData.id === group_id) {
                        targetGroup = groupData;
                        break;
                    }
                } catch (error) {
                    console.warn(groupFile, 'group file is corrupted:', error);
                }
            }

            if (!Array.isArray(targetGroup?.chats)) {
                return send(c, []);
            }

            // Find group chat files for given group ID
            const groupChatsDir = directories.groupChats;
            chatFiles = targetGroup.chats
                .map((chatId) => path.join(groupChatsDir, `${chatId}.jsonl`))
                .filter((fileName) => fs.existsSync(fileName));
        } else {
            // Regular character chat directory
            const character_name = avatar_url.replace('.png', '');
            const directoryPath = path.join(directories.chats, character_name);

            if (!fs.existsSync(directoryPath)) {
                return send(c, []);
            }

            chatFiles = fs
                .readdirSync(directoryPath)
                .filter((file) => path.extname(file) === '.jsonl')
                .map((fileName) => path.join(directoryPath, fileName));
        }

        /**
         * @type {SearchChatResult[]}
         * @typedef {object} SearchChatResult
         * @property {string} [file_name] - The name of the chat file
         * @property {string} [file_size] - The size of the chat file in a human-readable format
         * @property {number} [message_count] - The number of messages in the chat
         * @property {number|string} [last_mes] - The timestamp of the last message
         * @property {string} [preview_message] - A preview of the last message
         */
        const results = [];

        /** @type {string[]} */
        const fragments = query
            ? query
                  .trim()
                  .toLowerCase()
                  .split(/\s+/)
                  .filter((x) => x)
            : [];

        /** @type {ChatMatchFunction} */
        const hasTextMatch = (textArray) => {
            if (fragments.length === 0) {
                return true;
            }
            return fragments.every((fragment) =>
                textArray.some((text) =>
                    String(text ?? '')
                        .toLowerCase()
                        .includes(fragment),
                ),
            );
        };

        for (const chatFile of chatFiles) {
            const matcher = query ? hasTextMatch : null;
            const chatInfo = await getChatInfo(chatFile, {}, false, matcher);
            const hasMatch = chatInfo.match || hasTextMatch([chatInfo.file_id ?? '']);

            // Skip corrupted or invalid chat files
            if (!chatInfo.file_name) {
                continue;
            }

            // Empty chats without a file name match are skipped when searching with a query
            if (query && chatInfo.chat_items === 0 && !hasMatch) {
                continue;
            }

            // If no search query or a match was found, include the chat in results
            if (!query || hasMatch) {
                results.push({
                    file_name: chatInfo.file_id,
                    file_size: chatInfo.file_size,
                    message_count: chatInfo.chat_items,
                    last_mes: chatInfo.last_mes,
                    preview_message: getPreviewMessage(chatInfo.mes),
                });
            }
        }

        return send(c, results);
    } catch (error) {
        console.error('Chat search error:', error);
        return sendJson(c, { error: 'Search failed' }, 500);
    }
});

router.post('/recent', async (c) => {
    try {
        const body = getBody(c);
        const { directories } = getUser(c);
        /** @typedef {{pngFile?: string, groupId?: string, filePath: string, mtime: number}} ChatFile */
        /** @type {ChatFile[]} */
        const allChatFiles = [];
        /** @typedef {{file_name: string, avatar?: string, group?: string}} PinnedChat */
        /** @type {PinnedChat[]} */
        const pinnedChats = Array.isArray(body.pinned) ? body.pinned : [];

        const getCharacterChatFiles = async () => {
            const pngDirents = await fs.promises.readdir(directories.characters, { withFileTypes: true });
            const pngFiles = pngDirents.filter((e) => e.isFile() && path.extname(e.name) === '.png').map((e) => e.name);

            for (const pngFile of pngFiles) {
                const chatsDirectory = pngFile.replace('.png', '');
                const pathToChats = path.join(directories.chats, chatsDirectory);
                if (!fs.existsSync(pathToChats)) {
                    continue;
                }
                const pathStats = await fs.promises.stat(pathToChats);
                if (pathStats.isDirectory()) {
                    const chatFiles = await fs.promises.readdir(pathToChats);
                    const jsonlFiles = chatFiles.filter((file) => path.extname(file) === '.jsonl');

                    for (const file of jsonlFiles) {
                        const filePath = path.join(pathToChats, file);
                        const stats = await fs.promises.stat(filePath);
                        allChatFiles.push({ pngFile, filePath, mtime: stats.mtimeMs });
                    }
                }
            }
        };

        const getGroupChatFiles = async () => {
            const groupDirents = await fs.promises.readdir(directories.groups, { withFileTypes: true });
            const groups = groupDirents
                .filter((e) => e.isFile() && path.extname(e.name) === '.json')
                .map((e) => e.name);

            for (const group of groups) {
                try {
                    const groupPath = path.join(directories.groups, group);
                    const groupContents = await fs.promises.readFile(groupPath, 'utf8');
                    const groupData = JSON.parse(groupContents);

                    if (Array.isArray(groupData.chats)) {
                        for (const chat of groupData.chats) {
                            const filePath = path.join(directories.groupChats, `${chat}.jsonl`);
                            if (!fs.existsSync(filePath)) {
                                continue;
                            }
                            const stats = await fs.promises.stat(filePath);
                            allChatFiles.push({ groupId: groupData.id, filePath, mtime: stats.mtimeMs });
                        }
                    }
                } catch (error) {
                    // Skip group files that can't be read or parsed
                    continue;
                }
            }
        };

        const getRootChatFiles = async () => {
            const dirents = await fs.promises.readdir(directories.chats, { withFileTypes: true });
            const chatFiles = dirents.filter((e) => e.isFile() && path.extname(e.name) === '.jsonl').map((e) => e.name);

            for (const file of chatFiles) {
                const filePath = path.join(directories.chats, file);
                const stats = await fs.promises.stat(filePath);
                allChatFiles.push({ filePath, mtime: stats.mtimeMs });
            }
        };

        await Promise.allSettled([getCharacterChatFiles(), getGroupChatFiles(), getRootChatFiles()]);

        const max = parseInt(body.max ?? Number.MAX_SAFE_INTEGER) + pinnedChats.length;
        // A rename can omit the unused owner field. Two absent group IDs do not identify the same character.
        const isPinned = (/** @type {ChatFile} */ chatFile) =>
            pinnedChats.some(
                (p) =>
                    p.file_name === path.basename(chatFile.filePath) &&
                    (p.avatar ?? '') === (chatFile.pngFile ?? '') &&
                    (p.group ?? '') === (chatFile.groupId ?? ''),
            );
        const recentChats = allChatFiles
            .sort((a, b) => {
                const isAPinned = isPinned(a);
                const isBPinned = isPinned(b);

                if (isAPinned && !isBPinned) return -1;
                if (!isAPinned && isBPinned) return 1;

                return b.mtime - a.mtime;
            })
            .slice(0, max);
        const jsonFilesPromise = recentChats.map((file) => {
            const withMetadata = !!body.metadata;
            return file.groupId
                ? getChatInfo(file.filePath, { group: file.groupId }, withMetadata)
                : getChatInfo(file.filePath, { avatar: file.pngFile }, withMetadata);
        });

        const chatData = (await Promise.allSettled(jsonFilesPromise))
            .filter((x) => x.status === 'fulfilled')
            .map((x) => x.value);
        const validFiles = chatData.filter((i) => i.file_name);

        return send(c, validFiles);
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});
