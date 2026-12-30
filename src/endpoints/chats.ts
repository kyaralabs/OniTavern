import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import process from 'node:process';

import sanitize from 'sanitize-filename';
import { sync as writeFileAtomicSync } from 'write-file-atomic';
import _ from 'lodash';

import { getBody } from '../request-body.ts';
import { groupChatIds, type GroupFile } from './groups.ts';
import { flattenChubChat, importJsonChats } from './chat-imports.ts';
import { MiB } from '../middleware/request-limits.ts';
import { validateFileName } from '../middleware/validateFileName.ts';
import { type Context, createRouter, getUpload, getUser, send, sendJson, sendStatus } from '../routing.ts';
import {
    getConfigValue,
    humanizedDateTime,
    tryParse,
    generateTimestamp,
    copyBackup,
    listBackupFiles,
    removeOldBackups,
    formatBytes,
    tryWriteFileSync,
    safeReadFileSync,
    tryDeleteFile,
    readFirstLine,
    isPathUnderParent,
} from '../util.ts';

const isBackupEnabled = getConfigValue('backups.chat.enabled', true, 'boolean');
const maxTotalChatBackups = getConfigValue('backups.chat.maxTotalBackups', -1, 'number');
const throttleInterval = getConfigValue('backups.chat.throttleInterval', 10_000, 'number');
const checkIntegrity = getConfigValue('backups.chat.checkIntegrity', true, 'boolean');

export const CHAT_BACKUPS_PREFIX = 'chat_';

/**
 * Builds a stable filename key for a chat's backups.
 * Non-ASCII characters are replaced with underscores, so names such as CJK ones
 * would all collapse to the same key and share one backup quota. A short hash of
 * the raw name keeps those keys distinct while ASCII names stay unchanged (#5780).
 */
export function getBackupKey(name: string) {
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
 */
function backupChat(directory: string, name: string, data: ChatSource) {
    try {
        if (!isBackupEnabled) {
            return;
        }
        name = getBackupKey(name);

        const backupPrefix = typeof data === 'string' ? CHAT_BACKUPS_PREFIX : 'chat_pre_overwrite_';
        const prefix = `${backupPrefix}${name}_`;
        const suffix = /^(\d{8}-\d{6})(?:-(\d+))?\.jsonl$/;

        if (typeof data === 'string') {
            tryWriteFileSync(path.join(directory, `${prefix}${generateTimestamp()}.jsonl`), data);
        } else {
            fs.mkdirSync(directory, { recursive: true });
            copyBackup(data.path, directory, prefix, listBackupFiles(directory, prefix, suffix));
        }
        removeOldBackups(directory, prefix, suffix);
        removeOldBackups(directory, backupPrefix, /_(\d{8}-\d{6})(?:-(\d+))?\.jsonl$/, maxTotalChatBackups);
    } catch (err) {
        console.error(`Could not backup chat for ${name}`, err);
    }
}

const backupFunctions = new Map<string, _.DebouncedFunc<typeof backupChat>>();

/**
 * Gets a backup function for a user and chat.
 * Throttling is keyed per user and chat so that rapid saves in one chat cannot
 * swallow the throttled backup of another chat saved in the same window.
 */
function getBackupFunction(handle: string, name: string) {
    const key = `${handle} ${name}`;
    let backup = backupFunctions.get(key);
    if (!backup) {
        backup = _.throttle(backupChat, throttleInterval, { leading: true, trailing: true });
        backupFunctions.set(key, backup);
    }
    return backup;
}

/** Keep at most the last 400 characters for search results. */
function getPreviewMessage(lastMessage?: string) {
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

function checkHeaderIntegrity(filePath: string, firstLine: string, integritySlug: unknown) {
    const jsonData = tryParse<ChatRecord>(firstLine.replace(/^\uFEFF/, ''));

    // If the first line of a non-empty file is not a JSON object, the file may be corrupted or truncated.
    // Fail the check so the client asks for an explicit overwrite confirmation instead of silently losing data.
    if (typeof jsonData !== 'object' || jsonData === null || Array.isArray(jsonData)) {
        console.warn(
            `File "${filePath}" is not empty, but its first line could not be parsed as a chat header. Overwriting it requires an explicit confirmation.`,
        );
        return false;
    }

    const chatIntegrity = jsonData.chat_metadata?.integrity;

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

// Chat files can include additional message and extension fields, which are kept verbatim.
type ChatRecord = {
    name?: string;
    user_name?: string;
    character_name?: string;
    chat_metadata?: { integrity?: unknown };
    mes?: string;
    send_date?: string | number;
    is_system?: boolean;
    extra?: { display_text?: string };
};

type ChatSource = string | { path: string };
type ChatFile = { pngFile?: string; groupId?: GroupFile['id']; filePath: string; mtime: number };
type ChatOwner = { avatar?: string; group?: GroupFile['id'] };
type ChatMatchFunction = (lines: string[]) => boolean;

/** A chat deleted during a scan returns only its match flag. */
export type ChatInfo = ChatOwner & {
    /** Filename without the extension. */
    file_id?: string;
    file_name?: string;
    /** Human-readable size. */
    file_size?: string;
    chat_items?: number;
    mes?: string;
    last_mes?: number | string;
    chat_metadata?: object;
    match: boolean;
};

/** Read the header and last message, optionally searching message text. */
export async function getChatInfo(
    pathToFile: string,
    additionalData: ChatOwner = {},
    withMetadata = false,
    matcher: ChatMatchFunction | null = null,
): Promise<ChatInfo> {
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
        if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
            return chatVanished();
        }
        throw error;
    }

    const chatData: ChatInfo = {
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

        // The file can still disappear between stat and opening the stream.
        function readError(error: NodeJS.ErrnoException) {
            if (error.code === 'ENOENT') {
                res(chatVanished());
                return;
            }
            rej(error);
        }
        fileStream.on('error', readError);
        const rl = readline.createInterface({ input: fileStream, crlfDelay: Infinity });
        // readline re-emits input stream errors and needs its own listener.
        rl.on('error', readError);

        let lastLine: string | undefined;
        let itemCounter = 0;
        let hasAnyMatch = false;
        let matchBuffer: string[] = [];
        rl.on('line', (line) => {
            if (withMetadata && itemCounter === 0) {
                const jsonData = tryParse<ChatRecord>(line);
                if (jsonData && _.isObjectLike(jsonData.chat_metadata)) {
                    chatData.chat_metadata = jsonData.chat_metadata;
                }
            }
            // A headerless group import starts with a searchable message.
            if (hasMatcher && !hasAnyMatch) {
                const jsonData = tryParse<ChatRecord>(line);
                if (jsonData && (itemCounter > 0 || typeof jsonData.mes === 'string')) {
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
                const jsonData = tryParse<ChatRecord>(lastLine);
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

const revisionHeader = 'X-Chat-Revision';

function revision(data: string | null) {
    return data === null ? 'new' : crypto.hash('sha256', data);
}

class IntegrityMismatchError extends Error {}
class ChatConflictError extends Error {}

type ChatSave = ReturnType<typeof getBody<'POST /api/chats/save'>>;

/** Save a chat after checking its integrity unless the user confirmed an overwrite. */
export async function trySaveChat(
    chatData: ChatSave['chat'],
    filePath: string,
    skipIntegrityCheck = false,
    handle: string,
    cardName: string,
    backupDirectory: string,
    baseRevision?: string,
) {
    const jsonlData = chatData.map((m) => JSON.stringify(m)).join('\n');

    const doIntegrityCheck = checkIntegrity && !skipIntegrityCheck;
    const metadata = doIntegrityCheck ? chatData[0]?.chat_metadata : undefined;
    const chatIntegritySlug =
        metadata && typeof metadata === 'object' && 'integrity' in metadata ? metadata.integrity : undefined;

    // From the revision check through the atomic write, never yield to another save.
    if (baseRevision !== undefined) {
        const current = safeReadFileSync(filePath);
        if (revision(current) !== baseRevision) {
            // A patch can keep CRLF and whitespace that a full retry normalizes.
            // Acknowledge identical records without rewriting them or changing their revision.
            if (current !== null && (current === jsonlData || _.isEqual(current.split('\n').map(tryParse), chatData))) {
                return current;
            }
            throw new ChatConflictError();
        }
        if (
            current &&
            doIntegrityCheck &&
            !checkHeaderIntegrity(filePath, current.split('\n', 1)[0], chatIntegritySlug)
        ) {
            throw new IntegrityMismatchError('Chat integrity check failed');
        }
    } else if (doIntegrityCheck) {
        // A legacy save reads just the header. Another save may replace the file while it is open.
        const before = fs.statSync(filePath, { bigint: true, throwIfNoEntry: false });
        if (before?.size) {
            const header = await readFirstLine(filePath);
            const after = fs.statSync(filePath, { bigint: true, throwIfNoEntry: false });
            // Metadata-only changes update ctime without changing the chat.
            if (before.ino !== after?.ino || before.mtimeNs !== after.mtimeNs || before.size !== after.size) {
                throw new IntegrityMismatchError(`File changed during the integrity check for "${filePath}".`);
            }
            if (!checkHeaderIntegrity(filePath, header, chatIntegritySlug)) {
                throw new IntegrityMismatchError(`Chat integrity check failed for "${filePath}".`);
            }
        }
    }
    if (skipIntegrityCheck && isBackupEnabled && fs.statSync(filePath, { throwIfNoEntry: false })?.size) {
        // Bypass the throttle and keep the prior version separate from the backup of the new one.
        backupChat(backupDirectory, cardName, { path: filePath });
    }
    tryWriteFileSync(filePath, jsonlData);
    getBackupFunction(handle, cardName)(backupDirectory, cardName, jsonlData);
    return jsonlData;
}

function groupChatFile(c: Context, id: string | number) {
    return id ? path.join(getUser(c).directories.groupChats, sanitize(`${id}.jsonl`)) : null;
}

function characterChatFile(c: Context, { avatar_url, file_name }: Pick<ChatSave, 'avatar_url' | 'file_name'>) {
    const { chats } = getUser(c).directories;
    const name = avatar_url.replace('.png', '');
    const file = path.join(chats, name, sanitize(`${file_name}.jsonl`));
    return isPathUnderParent(chats, file) ? { file, name } : null;
}

function groupTarget(c: Context, id: string | number) {
    const file = groupChatFile(c, id);
    return file ? { file, name: String(id) } : null;
}

async function saveChat(
    c: Context,
    target: { file: string; name: string } | null,
    body: Pick<ChatSave, 'chat' | 'force' | 'base_revision'>,
) {
    if (!target) return sendStatus(c, 400);
    try {
        const { directories, profile } = getUser(c);

        const data = await trySaveChat(
            body.chat,
            target.file,
            !!body.force,
            profile.handle,
            target.name,
            directories.backups,
            body.base_revision,
        );
        if (c.req.header(revisionHeader) === '1') c.header(revisionHeader, revision(data));
        return send(c, { ok: true });
    } catch (error) {
        if (error instanceof ChatConflictError) return send(c, { error: 'conflict' }, 409);
        if (error instanceof IntegrityMismatchError) {
            console.error(error.message);
            return send(c, { error: 'integrity' }, 400);
        }
        console.error(error);
        return send(c, { error: 'An error has occurred, see the console logs for more information.' }, 500);
    }
}

router.post('/save', validateAvatarUrl, (c) => {
    const body = getBody<'POST /api/chats/save'>(c);
    return saveChat(c, characterChatFile(c, body), body);
});

// Never append in place. A failed write must leave either the old chat or the complete new one.
// Clone shared blocks where possible. Other filesystems use the existing atomic replacement.
function writePatch(file: string, data: string, lines: string[], offset: number) {
    if (!offset) return tryWriteFileSync(file, data);
    const copy = path.join(path.dirname(file), crypto.randomUUID() + '.tmp');
    try {
        try {
            fs.copyFileSync(file, copy, fs.constants.COPYFILE_FICLONE_FORCE);
        } catch {
            return tryWriteFileSync(file, data);
        }
        const tail = '\n' + lines.slice(offset + 1).join('\n');
        fs.truncateSync(copy, Buffer.byteLength(data) - Buffer.byteLength(tail));
        fs.appendFileSync(copy, tail, { flush: true });
        fs.renameSync(copy, file);
    } finally {
        fs.rmSync(copy, { force: true });
    }
}

router.post('/patch', validateAvatarUrl, (c) => {
    const body = getBody<'POST /api/chats/patch'>(c);
    const target = 'id' in body ? groupTarget(c, body.id) : characterChatFile(c, body);
    if (!target || body.offset > body.count) return sendStatus(c, 400);

    const { file, name } = target;
    const current = safeReadFileSync(file);
    if (current === null || revision(current) !== body.revision) return send(c, { error: 'conflict' }, 409);
    const lines = current.split('\n');
    if (lines.length !== body.count + 1) return sendStatus(c, 422);
    if (checkIntegrity && !checkHeaderIntegrity(file, lines[0], body.header.chat_metadata.integrity)) {
        return send(c, { error: 'integrity' }, 400);
    }

    const header = JSON.stringify(body.header);
    const offset = header === lines[0] ? body.offset : 0;
    lines[0] = header;
    body.messages.forEach((message, index) => {
        lines[body.offset + index + 1] = JSON.stringify(message);
    });
    const data = lines.join('\n');
    if (Buffer.byteLength(data) > 256 * MiB) return sendStatus(c, 413);
    if (data !== current) writePatch(file, data, lines, offset);
    const { profile, directories } = getUser(c);
    getBackupFunction(profile.handle, name)(directories.backups, name, data);
    c.header(revisionHeader, revision(data));
    return send(c, { ok: true });
});

/** Dropping even one unreadable row loses it on the next save. */
function getChatData(c: Context, chatFilePath: string) {
    const chatJSON = safeReadFileSync(chatFilePath);
    const rows = (chatJSON ?? '')
        .replace(/^\uFEFF/, '')
        .split('\n')
        .filter((line) => line.trim())
        .map((line) => {
            const row: unknown = JSON.parse(line);
            if (!_.isPlainObject(row)) throw new Error('Invalid chat record');
            return row;
        });
    if (c.req.header(revisionHeader) === '1') c.header(revisionHeader, revision(chatJSON));
    return rows;
}

router.post('/get', validateAvatarUrl, (c) => {
    try {
        const body = getBody<'POST /api/chats/get'>(c);
        const { directories } = getUser(c);
        const dirName = body.avatar_url.replace('.png', '');
        const directoryPath = path.join(directories.chats, dirName);
        if (!isPathUnderParent(directories.chats, directoryPath)) {
            return sendStatus(c, 400);
        }
        if (!fs.existsSync(directoryPath)) {
            fs.mkdirSync(directoryPath);
            if (c.req.header(revisionHeader) !== '1') return send(c, {});
        }

        if (!body.file_name) {
            return send(c, {});
        }

        const chatFileName = `${body.file_name}.jsonl`;
        const chatFilePath = path.join(directoryPath, sanitize(chatFileName));

        return send(c, getChatData(c, chatFilePath));
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});

router.post('/rename', validateAvatarUrl, (c) => {
    try {
        const body = getBody<'POST /api/chats/rename'>(c);
        const { directories } = getUser(c);
        if (!body.original_file || !body.renamed_file) {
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
        const body = getBody<'POST /api/chats/delete'>(c);
        const { directories } = getUser(c);
        const dirName = body.avatar_url.replace('.png', '');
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

/** Return the transcript or null if a record cannot be printed. */
async function exportChatAsText(filename: string) {
    await using file = await fs.promises.open(filename);
    let result = '';
    for await (const line of file.readLines()) {
        try {
            const { is_system, name, mes, extra }: ChatRecord = JSON.parse(line);
            if (is_system || !mes) continue;
            const message = (extra?.display_text || mes).replace(/\r\n/g, '\n');
            result += `${name}: ${message}\n\n`;
        } catch {
            return null;
        }
    }
    return result;
}

router.post('/export', validateAvatarUrl, async (c) => {
    const body = getBody<'POST /api/chats/export'>(c);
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
 * @param chats Converted JSONL or the original upload to copy byte for byte
 * @param characterName Omitted for group chats
 */
function saveImportedChats(directory: string, chats: ChatSource[], characterName?: string) {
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
    }
});

router.post('/import', validateAvatarUrl, (c) => {
    const body = getBody<'POST /api/chats/import'>(c);
    const { directories } = getUser(c);
    const upload = getUpload(c);
    if (!upload) return sendStatus(c, 400);

    const format = body.file_type;
    const avatarUrl = body.avatar_url.replace('.png', '');
    const characterName = sanitize(body.character_name) || 'Character';
    const userName = sanitize(body.user_name) || 'User';

    const directoryPath = path.join(directories.chats, avatarUrl);
    if (!isPathUnderParent(directories.chats, directoryPath)) {
        return sendStatus(c, 400);
    }

    try {
        const data = fs.readFileSync(upload.path, 'utf8');
        let chats: ChatSource[];

        if (format === 'json') {
            const imported = importJsonChats(data, userName, characterName);
            if (!imported) {
                console.error('Incorrect chat format .json');
                return send(c, { error: true });
            }
            chats = imported;
        } else {
            const lines = data.split('\n');
            const header = lines[0];

            const jsonData: ChatRecord = JSON.parse(header);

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
                flattenedChat = flattenChubChat(lines);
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
    }
});

router.post('/group/get', (c) => {
    const file = groupChatFile(c, getBody<'POST /api/chats/group/get'>(c).id);
    return file ? send(c, getChatData(c, file)) : sendStatus(c, 400);
});

router.post('/group/info', async (c) => {
    try {
        const file = groupChatFile(c, getBody<'POST /api/chats/group/info'>(c).id);
        return file ? send(c, await getChatInfo(file)) : sendStatus(c, 400);
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});

router.post('/group/delete', (c) => {
    try {
        const file = groupChatFile(c, getBody<'POST /api/chats/group/delete'>(c).id);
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

router.post('/group/save', (c) => {
    const body = getBody<'POST /api/chats/group/save'>(c);
    return saveChat(c, groupTarget(c, body.id), body);
});

router.post('/search', validateAvatarUrl, async (c) => {
    try {
        const { directories } = getUser(c);
        const { query, avatar_url, group_id } = getBody<'POST /api/chats/search'>(c);

        let chatFiles: string[];

        if (group_id) {
            // Find group's chat IDs first
            const groupDir = directories.groups;
            const groupFiles = fs.readdirSync(groupDir).filter((file) => path.extname(file) === '.json');

            let targetGroup: GroupFile | undefined;
            for (const groupFile of groupFiles) {
                try {
                    const groupData: GroupFile = JSON.parse(fs.readFileSync(path.join(groupDir, groupFile), 'utf8'));
                    if (groupData.id === group_id) {
                        targetGroup = groupData;
                        break;
                    }
                } catch (error) {
                    console.warn(groupFile, 'group file is corrupted:', error);
                }
            }

            if (!targetGroup) {
                return send(c, []);
            }

            // Find group chat files for given group ID
            const groupChatsDir = directories.groupChats;
            chatFiles = groupChatIds(targetGroup)
                .map((chatId) => path.join(groupChatsDir, `${chatId}.jsonl`))
                .filter((fileName) => fs.existsSync(fileName));
        } else {
            // Regular character chat directory
            if (!avatar_url) return send(c, []);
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

        const results: (Pick<ChatInfo, 'file_name' | 'file_size' | 'last_mes'> & {
            message_count?: number;
            preview_message: string;
        })[] = [];
        const fragments = query?.toLowerCase().split(/\s+/).filter(Boolean) ?? [];

        const hasTextMatch: ChatMatchFunction = (textArray) => {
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

            // Skip chats that disappeared during the scan.
            if (!chatInfo.file_name) {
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
        const body = getBody<'POST /api/chats/recent'>(c);
        const { directories } = getUser(c);
        const allChatFiles: ChatFile[] = [];
        const pinnedChats = body.pinned ?? [];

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
                    const groupData: GroupFile = JSON.parse(groupContents);

                    for (const chat of groupChatIds(groupData)) {
                        const filePath = path.join(directories.groupChats, `${chat}.jsonl`);
                        if (!fs.existsSync(filePath)) {
                            continue;
                        }
                        const stats = await fs.promises.stat(filePath);
                        allChatFiles.push({ groupId: groupData.id, filePath, mtime: stats.mtimeMs });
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

        const max = parseInt(String(body.max ?? Number.MAX_SAFE_INTEGER)) + pinnedChats.length;
        // A rename can omit the unused owner field. Two absent group IDs do not identify the same character.
        const isPinned = (chatFile: ChatFile) =>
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
