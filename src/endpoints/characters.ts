import path from 'node:path';
import fs from 'node:fs';

import sanitize from 'sanitize-filename';
import _ from 'lodash';
import mime from 'mime-types';

import { DEFAULT_AVATAR_PATH } from '../constants.ts';
import { forbiddenRegExp, validateFileName } from '../middleware/validateFileName.ts';
import { getBody } from '../request-body.ts';
import {
    type Context,
    type Visitor,
    createRouter,
    getQuery,
    getUpload,
    getUser,
    send,
    sendStatus,
} from '../routing.ts';
import { deepMerge, tryParse, getConfigValue, toBoolean, mutateJsonString, createTurns } from '../util.ts';
import { TavernCardValidator } from '../validator/TavernCardValidator.ts';
import { read, write } from '../character-card-parser.ts';
import { processCharacter, getCharaCardV2, unsetPrivateFields, charaFormatData } from '../character-data.ts';
import { getPngName, formatImportFunctions } from '../character-imports.ts';
import { diskCache, readCharacterData, writeCharacterData } from '../character-storage.ts';
import { invalidateThumbnail } from './thumbnails.ts';
import { getChatInfo } from './chats.ts';
import cacheBuster from '../middleware/cacheBuster.ts';

const lazyLoad = getConfigValue<unknown>('performance.lazyLoadCharacters', 'auto');
const listMode = lazyLoad === 'auto' ? 'auto' : toBoolean(lazyLoad) ? 'shallow' : 'full';

export const router = createRouter();
const validateAvatarUrl = validateFileName('avatar_url');

/**
 * Runs what changes the characters of a user one task at a time, in the order in which the tasks come: the requests
 * to the routes below, and the removal of the whole folder of the user. Its key is that folder.
 */
export const inCharactersTurn = createTurns();

/**
 * Serialize changes to cards and persona pictures with account resets and removals. A slow picture
 * upload must finish before the next change reads the card or replaces its picture.
 */
export const inTurn = (handler: (c: Context) => Response | Promise<Response>) => (c: Context) =>
    inCharactersTurn(getUser(c).directories.root, () => handler(c));

router.post(
    '/create',
    validateFileName('file_name'),
    inTurn(async (c) => {
        const body = getBody<'POST /api/characters/create'>(c);
        const upload = getUpload(c);
        const user = getUser(c);
        try {
            body.ch_name = sanitize(body.ch_name);

            const card = charaFormatData(body, user.directories);
            if (body.require_world && body.world && !card.data?.character_book) return sendStatus(c, 422);
            const char = JSON.stringify(card);
            const internalName = body.file_name || (await getPngName(body.ch_name, user.directories));
            const avatarName = `${internalName}.png`;
            const chatsPath = path.join(user.directories.chats, internalName);

            if (!fs.existsSync(chatsPath)) fs.mkdirSync(chatsPath);

            if (upload) {
                await writeCharacterData(upload.path, char, avatarName, user, { crop: tryParse(getQuery(c).crop) });
            } else {
                await writeCharacterData(DEFAULT_AVATAR_PATH, char, avatarName, user);
            }
            return send(c, avatarName);
        } catch (err) {
            console.error(err);
            return sendStatus(c, 500);
        }
    }),
);

/**
 * Chat lookups strip the first .png. Only move or remove a folder when that
 * gives the exact card stem and filename cleanup would leave it unchanged.
 */
function chatFolderForChange(avatar: string) {
    const folder = avatar.replace('.png', '');
    return folder && `${folder}.png` === avatar && sanitize(folder) === folder ? folder : null;
}

router.post(
    '/rename',
    validateAvatarUrl,
    inTurn(async (c) => {
        const body = getBody<'POST /api/characters/rename'>(c);
        const user = getUser(c);
        const { avatar_url: oldAvatarName, new_name: requestedName } = body;

        if (!oldAvatarName || !requestedName) return sendStatus(c, 400);

        try {
            const newName = sanitize(requestedName);
            // With no character that a file name allows, the card would be saved as `.png`, which is not listed.
            if (!newName) {
                return sendStatus(c, 400);
            }

            const oldAvatarPath = path.join(user.directories.characters, oldAvatarName);
            const rawOldData = await readCharacterData(oldAvatarPath);
            const oldInternalName = chatFolderForChange(oldAvatarName);
            if (!oldInternalName) return sendStatus(c, 403);
            const newInternalName = await getPngName(newName, user.directories, { freeChats: true });
            const newAvatarName = `${newInternalName}.png`;
            if (!chatFolderForChange(newAvatarName)) return sendStatus(c, 403);

            const oldChatsPath = path.join(user.directories.chats, oldInternalName);
            const newChatsPath = path.join(user.directories.chats, newInternalName);

            // Replace the name in the card.
            const oldData = getCharaCardV2(JSON.parse(rawOldData), user.directories);
            _.set(oldData, 'data.name', newName);
            _.set(oldData, 'name', newName);
            const newData = JSON.stringify(oldData);

            // Write data to new location. If this fails, the chats and the old file stay where they are.
            await writeCharacterData(oldAvatarPath, newData, newAvatarName, user, { stored: true });

            // Rename chats folder
            if (fs.existsSync(oldChatsPath) && !fs.existsSync(newChatsPath)) {
                // Supplying a filter avoids a Node.js Windows copyDir crash while preserving all entries.
                // https://github.com/nodejs/node/issues/63970
                fs.cpSync(oldChatsPath, newChatsPath, { recursive: true, filter: () => true });
                fs.rmSync(oldChatsPath, { recursive: true, force: true });
            }

            // Remove the old character file
            fs.unlinkSync(oldAvatarPath);
            // A thumbnail kept for either name is not of the picture that now has it, if any.
            invalidateThumbnail(user.directories, 'avatar', oldAvatarName);
            invalidateThumbnail(user.directories, 'avatar', newAvatarName);

            // Return new avatar name to ST
            return send(c, { avatar: newAvatarName });
        } catch (err) {
            console.error(err);
            return sendStatus(c, 500);
        }
    }),
);

// The full card's date_added is the PNG's ctimeMs. Compare it inside the same turn as the write.
function matchingCard(avatarPath: string, expected: string) {
    const stat = fs.statSync(avatarPath, { throwIfNoEntry: false });
    return stat?.ctimeMs.toString() === expected ? stat : undefined;
}

router.post(
    '/edit',
    validateAvatarUrl,
    inTurn(async (c) => {
        const body = getBody<'POST /api/characters/edit'>(c);
        const upload = getUpload(c);
        const user = getUser(c);
        if (body.ch_name === '' || body.ch_name === '.') {
            console.warn('Error: invalid name.');
            return send(c, 'Error: invalid name.', 400);
        }

        try {
            const avatarPath = path.join(user.directories.characters, body.avatar_url);
            let card;
            if (body.if_unchanged === undefined) {
                card = charaFormatData(body, user.directories);
                card.chat = body.chat;
                card.create_date = body.create_date;
            } else {
                const stat = matchingCard(avatarPath, body.if_unchanged);
                if (!stat) return sendStatus(c, 409);
                card = charaFormatData(body, user.directories, JSON.parse(await readCharacterData(avatarPath, stat)));
                // Keep the date shown by processCharacter for a card without a creation date.
                card.create_date ||= new Date(Math.round(stat.ctimeMs)).toISOString();
            }
            const char = JSON.stringify(card);
            if (!upload) {
                await writeCharacterData(avatarPath, char, body.avatar_url, user, { stored: true });
            } else {
                await writeCharacterData(upload.path, char, body.avatar_url, user, {
                    crop: tryParse(getQuery(c).crop),
                });

                // The thumbnail is removed once the new picture is written: one that is made before is of the old one.
                invalidateThumbnail(user.directories, 'avatar', body.avatar_url);
                // Bust cache to reload the new avatar
                cacheBuster.bust(c.env.incoming, c.env.outgoing);
            }

            return sendStatus(c, 200);
        } catch (err) {
            console.error('An error occurred, character edit invalidated.', err);
            return sendStatus(c, 500);
        }
    }),
);

router.post(
    '/edit-avatar',
    validateAvatarUrl,
    inTurn(async (c) => {
        const body = getBody<'POST /api/characters/edit-avatar'>(c);
        const upload = getUpload(c);
        const user = getUser(c);
        try {
            if (!upload) {
                return send(c, 'Error: no file uploaded', 400);
            }

            if (!body.avatar_url) {
                return send(c, 'Error: no avatar_url in request body', 400);
            }

            const uploadPath = upload.path;
            if (!fs.existsSync(uploadPath)) {
                return send(c, 'Error: uploaded file does not exist', 400);
            }
            const characterPath = path.join(user.directories.characters, body.avatar_url);
            if (!fs.existsSync(characterPath)) {
                return send(c, 'Error: character file does not exist', 400);
            }
            const data = await readCharacterData(characterPath);
            if (!data) {
                return send(c, 'Error: failed to read character data', 400);
            }

            const crop = tryParse(getQuery(c).crop);
            await writeCharacterData(uploadPath, data, body.avatar_url, user, { crop });

            // Reset images caches
            cacheBuster.bust(c.env.incoming, c.env.outgoing);
            invalidateThumbnail(user.directories, 'avatar', body.avatar_url);

            return sendStatus(c, 200);
        } catch (err) {
            console.error('An error occurred while editing avatar', err);
            return sendStatus(c, 500);
        }
    }),
);

/**
 * Sentinel value that signals a field should be completely removed (unset)
 * from the character card rather than being set to any value. Use this in
 * the merge payload wherever a key should be deleted.
 *
 * Both the server and the frontend share this constant so that callers can
 * explicitly opt into deletion without overloading `null`.
 */
const UNSET_SENTINEL = '__@@UNSET@@__';

/** Maximum number of characters processed in parallel during bulk merge */
const BULK_MERGE_CONCURRENCY = 10;

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return _.isPlainObject(value);
}

/**
 * Recursively walks `source` and removes any key from `target` whose
 * corresponding value in `source` equals the {@link UNSET_SENTINEL}.
 * Called after {@link deepMerge} so that the sentinel gets replaced by
 * an actual key deletion.
 * @param target The merged character object to clean up
 * @param source The original update payload (pre-merge clone)
 */
function processUnsetSentinels(target: Record<string, unknown>, source: Record<string, unknown>) {
    for (const key of Object.keys(source)) {
        if (source[key] === UNSET_SENTINEL) {
            _.unset(target, key);
        } else if (isPlainObject(source[key]) && isPlainObject(target[key])) {
            processUnsetSentinels(target[key], source[key]);
        }
    }
}

/**
 * Reads a character card, applies a merge update (with sentinel-based
 * unsetting), validates the result, and writes it back.
 * @param filterPath Only update cards that already have a value at this path.
 */
async function mergeCharacterUpdate(
    avatar: string,
    updateData: Record<string, unknown>,
    user: Visitor,
    filterPath?: string | null,
) {
    const avatarPath = path.join(user.directories.characters, avatar);
    const pngStringData = await readCharacterData(avatarPath);
    if (!pngStringData) {
        return { ok: false, error: 'Invalid character file' };
    }

    const original: unknown = JSON.parse(pngStringData);

    if (typeof filterPath === 'string' && _.get(original, filterPath) === undefined) {
        return { ok: false, skipped: true };
    }

    const update = _.cloneDeep(updateData);
    _.unset(update, 'json_data');
    _.unset(original, 'json_data');

    const character = deepMerge(original, update);
    processUnsetSentinels(character, update);

    const validator = new TavernCardValidator(character);
    if (!validator.validate()) {
        return { ok: false, error: validator.lastValidationError ?? 'Validation failed' };
    }

    await writeCharacterData(avatarPath, JSON.stringify(character), avatar, user, { stored: true });
    return { ok: true };
}

/**
 * Handle a POST request to edit character properties.
 *
 * Operates in two modes depending on the request body:
 *
 * **Single mode** (default behavior) — when `avatar` (string) is present:
 *   Merges the request body with the selected character and validates the
 *   result against the supported TavernCard versions.
 *
 * **Bulk mode** — when `avatars` (array) is present:
 *   Applies the same merge to multiple characters in parallel. Supports:
 *   - An explicit list of avatars, or all characters when the array is empty
 *   - An optional server-side `filter` so only characters where a given
 *     JSON path exists are updated
 *
 * In both modes, any value equal to the sentinel `__@@UNSET@@__` will cause
 * that key to be **deleted** from the character card instead of being set.
 */
router.post('/merge-attributes', validateFileName('avatar'), async (c) => {
    const body = getBody<'POST /api/characters/merge-attributes'>(c);
    const user = getUser(c);
    /**
     * Runs a task in a turn of this user. A request for many characters takes a turn for each batch and not one for
     * all of them, so that the other requests of the user do not wait for the whole of it.
     */
    const runInTurn = <T>(task: () => Promise<T>) => inCharactersTurn(user.directories.root, task);

    try {
        // ── Bulk mode: avatars array is present ──────────────────
        if (Array.isArray(body.avatars)) {
            const { avatars, data, filter } = body;

            if (!isPlainObject(data)) {
                return send(c, { message: 'No valid update data provided.' }, 400);
            }

            for (const avatar of avatars) {
                if (forbiddenRegExp.test(avatar) || path.extname(avatar).toLowerCase() !== '.png') {
                    return send(c, { message: `Invalid avatar filename: ${avatar}` }, 400);
                }
            }

            const updated: string[] = [];
            const skipped: string[] = [];
            const failed: string[] = [];

            /**
             * Process a single character in bulk: read, filter, merge, validate, write.
             */
            const processOne = async (avatar: string) => {
                try {
                    const result = await mergeCharacterUpdate(avatar, data, user, filter?.path);
                    if (result.ok) {
                        updated.push(avatar);
                    } else if (result.skipped) {
                        skipped.push(avatar);
                    } else {
                        console.warn(`Bulk merge failed for ${avatar}:`, result.error);
                        failed.push(avatar);
                    }
                } catch (error) {
                    console.error(`Bulk merge failed for ${avatar}:`, error);
                    failed.push(avatar);
                }
            };

            /**
             * Process a batch of characters in parallel.
             * @param targets Avatar filenames of the whole request
             * @param start Where the batch starts in them
             */
            const processBatch = (targets: string[], start: number) =>
                Promise.allSettled(targets.slice(start, start + BULK_MERGE_CONCURRENCY).map(processOne));

            // Determine which avatar files to process, in the turn of the first batch: the requests before this
            // one may still add, rename or delete characters.
            const targetAvatars = await runInTurn(async () => {
                // Empty array → scan all characters in the directory
                const targets =
                    avatars.length > 0
                        ? avatars
                        : fs
                              .readdirSync(user.directories.characters)
                              .filter((file) => path.extname(file).toLowerCase() === '.png');
                await processBatch(targets, 0);
                return targets;
            });

            for (let i = BULK_MERGE_CONCURRENCY; i < targetAvatars.length; i += BULK_MERGE_CONCURRENCY) {
                await runInTurn(() => processBatch(targetAvatars, i));
            }

            return send(c, { updated, skipped, failed });
        }

        // ── Single mode (default behavior) ───────────────────────
        const { avatar } = body;
        if (avatar === undefined) return sendStatus(c, 400);
        const result = await runInTurn(() => mergeCharacterUpdate(avatar, body, user));
        if (result.ok) {
            return sendStatus(c, 200);
        }
        console.warn(result.error);
        return send(c, { message: `Validation failed for ${body.avatar}`, error: result.error }, 400);
    } catch (exception) {
        console.error(exception);
        return send(c, { message: 'Unexpected error while saving character.', error: String(exception) }, 500);
    }
});

router.post(
    '/delete',
    validateAvatarUrl,
    inTurn(async (c) => {
        const body = getBody<'POST /api/characters/delete'>(c);
        const { directories } = getUser(c);
        if (!body.avatar_url) {
            return sendStatus(c, 400);
        }

        if (body.avatar_url !== sanitize(body.avatar_url)) {
            console.error('Malicious filename prevented');
            return sendStatus(c, 403);
        }

        const avatarPath = path.join(directories.characters, body.avatar_url);
        if (body.if_unchanged !== undefined) {
            if (!matchingCard(avatarPath, body.if_unchanged)) return sendStatus(c, 409);
        } else if (!fs.existsSync(avatarPath)) {
            return sendStatus(c, 400);
        }

        const chatFolder = body.delete_chats == true ? chatFolderForChange(body.avatar_url) : undefined;
        if (chatFolder === null) return sendStatus(c, 403);

        fs.unlinkSync(avatarPath);
        diskCache.schedulePruning();
        invalidateThumbnail(directories, 'avatar', body.avatar_url);

        if (chatFolder) {
            try {
                await fs.promises.rm(path.join(directories.chats, chatFolder), {
                    recursive: true,
                    force: true,
                });
            } catch (err) {
                console.error(err);
                return sendStatus(c, 500);
            }
        }

        return sendStatus(c, 200);
    }),
);

router.post('/all', async (c) => {
    const { directories } = getUser(c);
    try {
        const files = fs.readdirSync(directories.characters);
        const pngFiles = files.filter((file) => file.endsWith('.png'));
        // Only the app opts in to restoring V2 cards from their raw JSON.
        const mode = listMode === 'auto' ? (getQuery(c).compact === 'true' ? 'compact' : 'full') : listMode;
        const cards = await Promise.all(pngFiles.map((file) => processCharacter(file, directories, mode)));
        const data = cards.filter((card) => card.name);
        return send(c, data);
    } catch (err) {
        console.error(err);
        const isRangeError = err instanceof RangeError;
        return send(c, { overflow: isRangeError, error: true }, 500);
    }
});

router.post('/get', validateAvatarUrl, async (c) => {
    const body = getBody<'POST /api/characters/get'>(c);
    const { directories } = getUser(c);
    try {
        const item = body.avatar_url;
        const filePath = path.join(directories.characters, item);

        if (!fs.existsSync(filePath)) {
            return sendStatus(c, 404);
        }

        const data = await processCharacter(item, directories);

        return send(c, data);
    } catch (err) {
        console.error(err);
        return sendStatus(c, 500);
    }
});

router.post('/chats', validateAvatarUrl, async (c) => {
    const body = getBody<'POST /api/characters/chats'>(c);
    const { directories } = getUser(c);
    try {
        const characterDirectory = body.avatar_url.replace('.png', '');
        const chatsDirectory = path.join(directories.chats, characterDirectory);

        if (!fs.existsSync(chatsDirectory)) {
            return send(c, { error: true });
        }

        const files = fs.readdirSync(chatsDirectory, { withFileTypes: true });
        const jsonFiles = files
            .filter((file) => file.isFile() && path.extname(file.name) === '.jsonl')
            .map((file) => file.name);

        if (jsonFiles.length === 0) {
            return send(c, []);
        }

        if (body.simple) {
            return send(
                c,
                jsonFiles.map((file) => ({ file_name: file, file_id: path.parse(file).name })),
            );
        }

        const withMetadata = !!body.metadata;
        const jsonFilesPromise = jsonFiles.map((file) =>
            getChatInfo(path.join(chatsDirectory, file), {}, withMetadata),
        );

        const chatData = (await Promise.allSettled(jsonFilesPromise))
            .filter((x) => x.status === 'fulfilled')
            .map((x) => x.value);
        const validFiles = chatData.filter((i) => i.file_name);

        return send(c, validFiles);
    } catch (error) {
        console.error(error);
        return send(c, { error: true });
    }
});

router.post(
    '/import',
    inTurn(async (c) => {
        const body = getBody<'POST /api/characters/import'>(c);
        const upload = getUpload(c);
        const user = getUser(c);
        if (!upload) return sendStatus(c, 400);

        const format = body.file_type;
        const name = body.preserved_name;
        const preservedFileName = typeof name === 'string' && name.length > 0 ? path.parse(name).name : undefined;

        try {
            if (body.if_unchanged !== undefined) {
                if (!preservedFileName || name !== preservedFileName + '.png') return sendStatus(c, 400);
                if (!matchingCard(path.join(user.directories.characters, name), body.if_unchanged))
                    return sendStatus(c, 409);
            }
            const fileName = await formatImportFunctions[format](upload.path, user, {
                preservedFileName,
                userName: body.user_name,
                requireReadable: body.if_unchanged !== undefined || body.require_readable === 'true',
            });

            if (!fileName) {
                console.warn('Failed to import character');
                return sendStatus(c, 400);
            }

            if (preservedFileName) {
                invalidateThumbnail(user.directories, 'avatar', `${preservedFileName}.png`);
            }

            return send(c, { file_name: fileName });
        } catch (err) {
            console.error(err);
            return send(c, { error: true });
        }
    }),
);

/** @param tail The part of the filename after the last underscore */
function parseCopyNumber(tail: string) {
    // Read the digits directly so rounding cannot cause two attempts to use the same filename.
    if (/^[+-]?\d+$/.test(tail)) return BigInt(tail);

    // Keep the old numbering for names like Mira_1.5, but a bare underscore has no number.
    const parsed = parseInt(tail);
    return Number.isFinite(parsed) && !Number.isNaN(Number(tail)) ? BigInt(parsed) : null;
}

router.post(
    '/duplicate',
    validateAvatarUrl,
    inTurn((c) => {
        const body = getBody<'POST /api/characters/duplicate'>(c);
        const { directories } = getUser(c);
        try {
            if (!body.avatar_url) {
                console.warn('avatar URL not found in request body');
                console.debug(body);
                return sendStatus(c, 400);
            }
            const directory = directories.characters;
            const filename = path.join(directory, sanitize(body.avatar_url));
            if (!fs.existsSync(filename)) {
                console.error('file for dupe not found', filename);
                return sendStatus(c, 404);
            }
            const { name, ext } = path.parse(filename);
            const separator = name.lastIndexOf('_');
            const number = separator < 0 ? null : parseCopyNumber(name.slice(separator + 1));
            const base = number === null ? name : name.slice(0, separator);
            let suffix = number ?? 0n;

            for (;;) {
                const copy = `${base}_${++suffix}${ext}`;
                const target = path.join(directory, copy);
                try {
                    fs.copyFileSync(filename, target, fs.constants.COPYFILE_EXCL);
                } catch (error) {
                    if (error && typeof error === 'object' && 'code' in error && error.code === 'EEXIST') continue;
                    throw error;
                }
                console.info(`${filename} was copied to ${target}`);
                return send(c, { path: copy });
            }
        } catch (error) {
            console.error(error);
            return send(c, { error: true });
        }
    }),
);

router.post('/export', validateAvatarUrl, async (c) => {
    const body = getBody<'POST /api/characters/export'>(c);
    const { directories } = getUser(c);
    try {
        if (!body.avatar_url) {
            return sendStatus(c, 400);
        }

        const filename = path.join(directories.characters, sanitize(body.avatar_url));

        if (!fs.existsSync(filename)) {
            return sendStatus(c, 404);
        }

        switch (body.format) {
            case 'png': {
                const rawBuffer = await fs.promises.readFile(filename);
                const rawData = read(rawBuffer);
                const mutatedData = mutateJsonString(rawData, unsetPrivateFields);
                const mutatedBuffer = write(rawBuffer, mutatedData);
                const contentType = mime.lookup(filename) || 'image/png';
                return c.body(mutatedBuffer, 200, {
                    'Content-Type': contentType,
                    'Content-Disposition': `attachment; filename="${encodeURI(path.basename(filename))}"`,
                });
            }
            case 'json': {
                try {
                    const json = await readCharacterData(filename);
                    const jsonObject = getCharaCardV2(JSON.parse(json), directories);
                    unsetPrivateFields(jsonObject);
                    return c.body(JSON.stringify(jsonObject, null, 4), 200, {
                        'Content-Type': 'application/json; charset=utf-8',
                    });
                } catch {
                    return sendStatus(c, 400);
                }
            }
        }

        return sendStatus(c, 400);
    } catch (err) {
        console.error('Character export failed', err);
        return sendStatus(c, 500);
    }
});
