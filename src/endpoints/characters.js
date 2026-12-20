import path from 'node:path';
import fs from 'node:fs';
import { promises as fsPromises } from 'node:fs';
import { Buffer } from 'node:buffer';
import { setImmediate } from 'node:timers/promises';

import sanitize from 'sanitize-filename';
import { sync as writeFileAtomicSync } from 'write-file-atomic';
import yaml from 'yaml';
import _ from 'lodash';
import mime from 'mime-types';
import storage from 'node-persist';

import { DEFAULT_AVATAR_PATH } from '../constants.ts';
import { forbiddenRegExp, validateFileName } from '../middleware/validateFileName.js';
import { createRouter, getBody, getQuery, getUpload, getUser, send, sendStatus } from '../routing.js';
import {
    deepMerge,
    humanizedDateTime,
    tryParse,
    MemoryLimitedMap,
    getConfigValue,
    mutateJsonString,
    clientRelativePath,
    getUniqueName,
    sanitizeSafeCharacterReplacements,
    getArrayBufferSlice,
    createTurns,
} from '../util.js';
import { TavernCardValidator } from '../validator/TavernCardValidator.ts';
import { parse, read, write, writeIfServerEncoded } from '../character-card-parser.ts';
import { readWorldInfoFile } from './worldinfo.js';
import { toCardPicture } from '../images.ts';
import { invalidateThumbnail } from './thumbnails.js';
import { importRisuSprites } from './sprites.js';
import { getUserDirectories } from '../users.js';
import { getChatInfo } from './chats.js';
import { ByafParser } from '../byaf.ts';
import { CharXParser, persistCharXAssets } from '../charx.ts';
import cacheBuster from '../middleware/cacheBuster.js';

/** @typedef {ReturnType<typeof getUser>} SignedInUser */

// With 100 MB limit it would take roughly 3000 characters to reach this limit
const memoryCacheCapacity = getConfigValue('performance.memoryCacheCapacity', '100mb');
const memoryCache = new MemoryLimitedMap(memoryCacheCapacity);
// Some Android devices require tighter memory management
const isAndroid = process.platform === 'android';
// Use shallow character data for the character list
const useShallowCharacters = !!getConfigValue('performance.lazyLoadCharacters', false, 'boolean');
const useDiskCache = !!getConfigValue('performance.useDiskCache', true, 'boolean');

class DiskCache {
    /**
     * @type {string}
     * @readonly
     */
    static DIRECTORY = 'characters';

    /**
     * @type {number}
     * @readonly
     */
    static SYNC_INTERVAL = 5 * 60 * 1000;

    /** @type {import('node-persist').LocalStorage} */
    #instance;

    /** @type {NodeJS.Timeout} */
    #syncInterval;

    /**
     * Queue of user handles to sync.
     * @type {Set<string>}
     * @readonly
     */
    syncQueue = new Set();

    /**
     * Path to the cache directory.
     * @returns {string}
     */
    get cachePath() {
        return path.join(globalThis.DATA_ROOT, '_cache', DiskCache.DIRECTORY);
    }

    /**
     * Returns the list of hashed keys in the cache.
     * @returns {string[]}
     */
    get hashedKeys() {
        return fs.readdirSync(this.cachePath);
    }

    /**
     * Processes the synchronization queue.
     * @returns {Promise<void>}
     */
    async #syncCacheEntries() {
        try {
            if (!useDiskCache || this.syncQueue.size === 0) {
                return;
            }

            const directories = [...this.syncQueue].map((entry) => getUserDirectories(entry));
            this.syncQueue.clear();

            await this.verify(directories);
        } catch (error) {
            console.error('Error while synchronizing cache entries:', error);
        }
    }

    /**
     * Gets the disk cache instance.
     * @returns {Promise<import('node-persist').LocalStorage>}
     */
    async instance() {
        if (this.#instance) {
            return this.#instance;
        }

        this.#instance = storage.create({
            dir: this.cachePath,
            ttl: false,
            forgiveParseErrors: true,
            expiredInterval: 0,
            // @ts-ignore
            maxFileDescriptors: 100,
        });
        await this.#instance.init();
        this.#syncInterval = setInterval(this.#syncCacheEntries.bind(this), DiskCache.SYNC_INTERVAL);
        return this.#instance;
    }

    /**
     * Verifies disk cache size and prunes it if necessary.
     * @param {import('../users.js').UserDirectoryList[]} directoriesList List of user directories
     * @returns {Promise<void>}
     */
    async verify(directoriesList) {
        try {
            if (!useDiskCache) {
                return;
            }

            const cache = await this.instance();
            const validKeys = new Set();
            for (const dir of directoriesList) {
                const files = fs.readdirSync(dir.characters, { withFileTypes: true });
                for (const file of files.filter((f) => f.isFile() && path.extname(f.name) === '.png')) {
                    const filePath = path.join(dir.characters, file.name);
                    const cacheKey = getCacheKey(filePath);
                    validKeys.add(path.parse(cache.getDatumPath(cacheKey)).base);
                }
            }
            for (const key of this.hashedKeys) {
                if (!validKeys.has(key)) {
                    await cache.removeItem(key);
                }
            }
        } catch (error) {
            console.error('Error while verifying disk cache:', error);
        }
    }

    dispose() {
        if (this.#syncInterval) {
            clearInterval(this.#syncInterval);
        }
    }
}

export const diskCache = new DiskCache();

/**
 * Gets the cache key for the specified image file.
 * @param {string} inputFile - Path to the image file
 * @returns {string} - Cache key
 */
function getCacheKey(inputFile) {
    if (fs.existsSync(inputFile)) {
        const stat = fs.statSync(inputFile);
        return `${inputFile}-${stat.mtimeMs}`;
    }

    return inputFile;
}

/**
 * Reads the character card from the specified image file.
 * @param {string} inputFile - Path to the image file
 * @param {string} inputFormat - 'png'
 * @returns {Promise<string | undefined>} - Character card data
 */
async function readCharacterData(inputFile, inputFormat = 'png') {
    const cacheKey = getCacheKey(inputFile);
    if (memoryCache.has(cacheKey)) {
        return memoryCache.get(cacheKey);
    }
    if (useDiskCache) {
        try {
            const cache = await diskCache.instance();
            const cachedData = await cache.getItem(cacheKey);
            if (cachedData) {
                return cachedData;
            }
        } catch (error) {
            console.warn('Error while reading from disk cache:', error);
        }
    }

    const result = await parse(inputFile, inputFormat);
    !isAndroid && memoryCache.set(cacheKey, result);
    if (useDiskCache) {
        try {
            const cache = await diskCache.instance();
            await cache.setItem(cacheKey, result);
        } catch (error) {
            console.warn('Error while writing to disk cache:', error);
        }
    }
    return result;
}

/**
 * Writes the character card to the specified image file. Throws if the card cannot be written.
 * @param {string|Buffer} inputFile - Path to the image file or image buffer
 * @param {string} data - Character card data
 * @param {string} outputFile - Target image file name
 * @param {SignedInUser} user
 * @param {object} [options] - Options
 * @param {Crop} [options.crop] - Crop parameters, for a new picture
 * @param {boolean} [options.stored] - The image is the path of the card as it is stored, not a new picture
 * @returns {Promise<void>}
 */
async function writeCharacterData(inputFile, data, outputFile, user, { crop, stored = false } = {}) {
    // Reset the cache
    for (const key of memoryCache.keys()) {
        if (Buffer.isBuffer(inputFile)) {
            break;
        }
        if (key.startsWith(inputFile)) {
            memoryCache.delete(key);
            break;
        }
    }
    if (useDiskCache && !Buffer.isBuffer(inputFile)) {
        diskCache.syncQueue.add(user.profile.handle);
    }
    /**
     * Reads the new picture and makes the picture of the card from it.
     * @returns {Promise<Buffer>} PNG file
     */
    async function getInputImage() {
        let file;
        try {
            file = Buffer.isBuffer(inputFile) ? inputFile : await fs.promises.readFile(inputFile);
            return await toCardPicture(file, crop);
        } catch (error) {
            // A file that the image library refuses is kept as it is.
            if (file && !Buffer.isBuffer(inputFile)) {
                console.error(`Failed to read image: ${inputFile}`, error);
                return file;
            }

            const message = file ? 'Failed to read image buffer.' : `Failed to read image: ${inputFile}.`;
            console.warn(message, 'Using a fallback image.', error);
            return await fs.promises.readFile(DEFAULT_AVATAR_PATH);
        }
    }

    /**
     * Puts the card in the new picture.
     * @returns {Promise<Buffer>} The image file with the card
     */
    async function writeInputImage() {
        const image = await getInputImage();
        try {
            return write(image, data);
        } catch (error) {
            // The picture of an archive that cannot take the card is replaced like one that cannot be read. An
            // animated PNG can be such a picture: only its still picture is read before it is kept, so its end
            // can be missing, or a chunk of its other frames can be damaged.
            if (!Buffer.isBuffer(inputFile)) {
                throw error;
            }
            console.warn('Failed to write to image buffer.', 'Using a fallback image.', error);
            return write(await fs.promises.readFile(DEFAULT_AVATAR_PATH), data);
        }
    }

    const outputImage =
        stored && typeof inputFile === 'string' ? await writeStoredImage(inputFile, data) : await writeInputImage();
    const outputImagePath = path.join(user.directories.characters, `${outputFile}.png`);

    writeFileAtomicSync(outputImagePath, outputImage);
}

/**
 * Puts the card in the stored image of a character.
 *
 * A picture in the form in which the server encodes one is not encoded again: it would give the same picture.
 * Any other file is encoded as a new picture is, and kept as it is when it is animated or when the image library
 * refuses it.
 * @param {string} imagePath Path to the stored image file
 * @param {string} data Character card data
 * @returns {Promise<Buffer>} The image file with the card
 */
async function writeStoredImage(imagePath, data) {
    let storedImage;
    try {
        storedImage = await fs.promises.readFile(imagePath);
    } catch (error) {
        // An image that is there but cannot be read fails the save: the fallback image must not replace it.
        if (error.code !== 'ENOENT') {
            throw error;
        }
        console.warn(`No image: ${imagePath}.`, 'Using a fallback image.');
        return write(await fs.promises.readFile(DEFAULT_AVATAR_PATH), data);
    }

    const outputImage = writeIfServerEncoded(storedImage, data);
    if (outputImage) {
        return outputImage;
    }

    /** @type {Buffer} */
    let image = storedImage;
    try {
        image = await toCardPicture(storedImage);
    } catch (error) {
        // A file that the image library refuses is kept as it is.
        console.error(`Failed to read image: ${imagePath}`, error);
    }

    return write(image, data);
}

/**
 * @typedef {Object} Crop
 * @property {number} x X-coordinate
 * @property {number} y Y-coordinate
 * @property {number} width Width
 * @property {number} height Height
 * @property {boolean} want_resize Resize the image to the standard avatar size
 */

/**
 * calculateChatSize - Calculates the total chat size for a given character.
 *
 * @param  {string} charDir The directory where the chats are stored.
 * @return { {chatSize: number, dateLastChat: number} }         The total chat size.
 */
const calculateChatSize = (charDir) => {
    let chatSize = 0;
    let dateLastChat = 0;

    if (fs.existsSync(charDir)) {
        const chats = fs.readdirSync(charDir);
        if (Array.isArray(chats) && chats.length) {
            for (const chat of chats) {
                const chatStat = fs.statSync(path.join(charDir, chat));
                chatSize += chatStat.size;
                dateLastChat = Math.max(dateLastChat, chatStat.mtimeMs);
            }
        }
    }

    return { chatSize, dateLastChat };
};

// Calculate the total string length of the data object
const calculateDataSize = (data) => {
    return typeof data === 'object' ? Object.values(data).reduce((acc, val) => acc + String(val).length, 0) : 0;
};

/**
 * Only get fields that are used to display the character list.
 * @param {object} character Character object
 * @returns {{shallow: true, [key: string]: any}} Shallow character
 */
const toShallow = (character) => {
    return {
        shallow: true,
        name: character.name,
        avatar: character.avatar,
        chat: character.chat,
        fav: character.fav,
        date_added: character.date_added,
        create_date: character.create_date,
        date_last_chat: character.date_last_chat,
        chat_size: character.chat_size,
        data_size: character.data_size,
        tags: character.tags,
        data: {
            name: _.get(character, 'data.name', ''),
            character_version: _.get(character, 'data.character_version', ''),
            creator: _.get(character, 'data.creator', ''),
            creator_notes: _.get(character, 'data.creator_notes', ''),
            tags: _.get(character, 'data.tags', []),
            extensions: {
                fav: _.get(character, 'data.extensions.fav', false),
                world: _.get(character, 'data.extensions.world', ''),
            },
        },
    };
};

/**
 * processCharacter - Process a given character, read its data and calculate its statistics.
 *
 * @param  {string} item The name of the character.
 * @param  {import('../users.js').UserDirectoryList} directories User directories
 * @param  {object} options Options for the character processing
 * @param  {boolean} options.shallow If true, only return the core character's metadata
 * @return {Promise<object>}     A Promise that resolves when the character processing is done.
 */
const processCharacter = async (item, directories, { shallow }) => {
    try {
        const imgFile = path.join(directories.characters, item);
        const imgData = await readCharacterData(imgFile);
        if (imgData === undefined) throw new Error('Failed to read character file');

        let jsonObject = getCharaCardV2(JSON.parse(imgData), directories, false);
        jsonObject.avatar = item;
        const character = jsonObject;
        character.json_data = imgData;
        const charStat = fs.statSync(path.join(directories.characters, item));
        character.date_added = charStat.ctimeMs;
        character.create_date = jsonObject.create_date || new Date(Math.round(charStat.ctimeMs)).toISOString();
        const chatsDirectory = path.join(directories.chats, item.replace('.png', ''));

        const { chatSize, dateLastChat } = calculateChatSize(chatsDirectory);
        character.chat_size = chatSize;
        character.date_last_chat = dateLastChat;
        character.data_size = calculateDataSize(jsonObject?.data);
        return shallow ? toShallow(character) : character;
    } catch (err) {
        console.error(`Could not process character: ${item}`);

        if (err instanceof SyntaxError) {
            console.error(`${item} does not contain a valid JSON object.`);
        } else {
            console.error('An unexpected error occurred: ', err);
        }

        return {
            date_added: 0,
            date_last_chat: 0,
            chat_size: 0,
        };
    }
};

/**
 * Convert a character object to Spec V2 format.
 * @param {object} jsonObject Character object
 * @param {import('../users.js').UserDirectoryList} directories User directories
 * @param {boolean} hoistDate Will set the chat and create_date fields to the current date if they are missing
 * @returns {object} Character object in Spec V2 format
 */
function getCharaCardV2(jsonObject, directories, hoistDate = true) {
    if (jsonObject.spec === undefined) {
        jsonObject = convertToV2(jsonObject, directories);

        if (hoistDate && !jsonObject.create_date) {
            jsonObject.create_date = new Date().toISOString();
        }
    } else {
        jsonObject = readFromV2(jsonObject);
    }
    return jsonObject;
}

/**
 * Convert a character object to Spec V2 format.
 * @param {object} char Character object
 * @param {import('../users.js').UserDirectoryList} directories User directories
 * @returns {object} Character object in Spec V2 format
 */
function convertToV2(char, directories) {
    // Simulate incoming data from frontend form
    const result = charaFormatData(
        {
            json_data: JSON.stringify(char),
            ch_name: char.name,
            description: char.description,
            personality: char.personality,
            scenario: char.scenario,
            first_mes: char.first_mes,
            mes_example: char.mes_example,
            creator_notes: char.creatorcomment,
            talkativeness: char.talkativeness,
            fav: char.fav,
            creator: char.creator,
            tags: char.tags,
            depth_prompt_prompt: char.depth_prompt_prompt,
            depth_prompt_depth: char.depth_prompt_depth,
            depth_prompt_role: char.depth_prompt_role,
        },
        directories,
    );

    result.chat = char.chat ?? `${char.name} - ${humanizedDateTime()}`;
    result.create_date = char.create_date;

    return result;
}

/**
 * Removes fields that are not meant to be shared.
 */
function unsetPrivateFields(char) {
    _.set(char, 'fav', false);
    _.set(char, 'data.extensions.fav', false);
    _.unset(char, 'chat');
}

function readFromV2(char) {
    if (_.isUndefined(char.data)) {
        console.warn(`Char ${char.name} has Spec v2 data missing`);
        return char;
    }

    // If 'json_data' was already saved, don't let it propagate
    _.unset(char, 'json_data');

    const fieldMappings = {
        name: 'name',
        description: 'description',
        personality: 'personality',
        scenario: 'scenario',
        first_mes: 'first_mes',
        mes_example: 'mes_example',
        talkativeness: 'extensions.talkativeness',
        fav: 'extensions.fav',
        tags: 'tags',
    };

    _.forEach(fieldMappings, (v2Path, charField) => {
        //console.info(`Migrating field: ${charField} from ${v2Path}`);
        const v2Value = _.get(char.data, v2Path);
        if (_.isUndefined(v2Value)) {
            let defaultValue = undefined;

            // Backfill default values for missing ST extension fields
            if (v2Path === 'extensions.talkativeness') {
                defaultValue = 0.5;
            }

            if (v2Path === 'extensions.fav') {
                defaultValue = false;
            }

            if (!_.isUndefined(defaultValue)) {
                //console.warn(`Spec v2 extension data missing for field: ${charField}, using default value: ${defaultValue}`);
                char[charField] = defaultValue;
            } else {
                console.warn(`Char ${char.name} has Spec v2 data missing for unknown field: ${charField}`);
                return;
            }
        }
        if (!_.isUndefined(char[charField]) && !_.isUndefined(v2Value) && String(char[charField]) !== String(v2Value)) {
            console.warn(
                `Char ${char.name} has Spec v2 data mismatch with Spec v1 for field: ${charField}`,
                char[charField],
                v2Value,
            );
        }
        char[charField] = v2Value;
    });

    char.chat = char.chat ?? `${char.name} - ${humanizedDateTime()}`;

    return char;
}

/**
 * Format character data to Spec V2 format.
 * @param {object} data Character data
 * @param {import('../users.js').UserDirectoryList} directories User directories
 * @returns
 */
function charaFormatData(data, directories) {
    // This is supposed to save all the foreign keys that ST doesn't care about
    const char = tryParse(data.json_data) || {};

    // Prevent erroneous 'json_data' recursive saving
    _.unset(char, 'json_data');

    // Checks if data.alternate_greetings is an array, a string, or neither, and acts accordingly. (expected to be an array of strings)
    const getAlternateGreetings = (data) => {
        if (Array.isArray(data.alternate_greetings)) return data.alternate_greetings;
        if (typeof data.alternate_greetings === 'string') return [data.alternate_greetings];
        return [];
    };

    // Spec V1 fields
    _.set(char, 'name', data.ch_name);
    _.set(char, 'description', data.description || '');
    _.set(char, 'personality', data.personality || '');
    _.set(char, 'scenario', data.scenario || '');
    _.set(char, 'first_mes', data.first_mes || '');
    _.set(char, 'mes_example', data.mes_example || '');

    // Old ST extension fields (for backward compatibility, will be deprecated)
    _.set(char, 'creatorcomment', data.creator_notes || '');
    _.set(char, 'avatar', 'none');
    _.set(char, 'chat', data.ch_name + ' - ' + humanizedDateTime());
    _.set(char, 'talkativeness', data.talkativeness || 0.5);
    _.set(char, 'fav', data.fav == 'true');
    _.set(
        char,
        'tags',
        typeof data.tags == 'string'
            ? data.tags
                  .split(',')
                  .map((x) => x.trim())
                  .filter((x) => x)
            : data.tags || [],
    );

    // Spec V2 fields
    _.set(char, 'spec', 'chara_card_v2');
    _.set(char, 'spec_version', '2.0');
    _.set(char, 'data.name', data.ch_name);
    _.set(char, 'data.description', data.description || '');
    _.set(char, 'data.personality', data.personality || '');
    _.set(char, 'data.scenario', data.scenario || '');
    _.set(char, 'data.first_mes', data.first_mes || '');
    _.set(char, 'data.mes_example', data.mes_example || '');

    // New V2 fields
    _.set(char, 'data.creator_notes', data.creator_notes || '');
    _.set(char, 'data.system_prompt', data.system_prompt || '');
    _.set(char, 'data.post_history_instructions', data.post_history_instructions || '');
    _.set(
        char,
        'data.tags',
        typeof data.tags == 'string'
            ? data.tags
                  .split(',')
                  .map((x) => x.trim())
                  .filter((x) => x)
            : data.tags || [],
    );
    _.set(char, 'data.creator', data.creator || '');
    _.set(char, 'data.character_version', data.character_version || '');
    _.set(char, 'data.alternate_greetings', getAlternateGreetings(data));

    // ST extension fields to V2 object
    _.set(char, 'data.extensions.talkativeness', data.talkativeness || 0.5);
    _.set(char, 'data.extensions.fav', data.fav == 'true');
    _.set(char, 'data.extensions.world', data.world || '');

    // Spec extension: depth prompt
    const depth_default = 4;
    const role_default = 'system';
    const depth_value = !isNaN(Number(data.depth_prompt_depth)) ? Number(data.depth_prompt_depth) : depth_default;
    const role_value = data.depth_prompt_role ?? role_default;
    _.set(char, 'data.extensions.depth_prompt.prompt', data.depth_prompt_prompt ?? '');
    _.set(char, 'data.extensions.depth_prompt.depth', depth_value);
    _.set(char, 'data.extensions.depth_prompt.role', role_value);

    if (data.world) {
        try {
            const file = readWorldInfoFile(directories, data.world, false);

            // File was imported - save it to the character book
            if (file && file.originalData) {
                _.set(char, 'data.character_book', file.originalData);
            }

            // File was not imported - convert the world info to the character book
            if (file && file.entries) {
                _.set(char, 'data.character_book', convertWorldInfoToCharacterBook(data.world, file.entries));
            }
        } catch {
            console.warn(`Failed to read world info file: ${data.world}. Character book will not be available.`);
        }
    }

    if (data.extensions) {
        try {
            const extensions = JSON.parse(data.extensions);
            // Deep merge the extensions object
            _.set(char, 'data.extensions', deepMerge(char.data.extensions, extensions));
        } catch {
            console.warn(`Failed to parse extensions JSON: ${data.extensions}`);
        }
    }

    return char;
}

/**
 * @param {string} name Name of World Info file
 * @param {object} entries Entries object
 */
function convertWorldInfoToCharacterBook(name, entries) {
    /** @type {{ entries: object[]; name: string }} */
    const result = { entries: [], name };

    for (const index in entries) {
        const entry = entries[index];

        const originalEntry = {
            id: entry.uid,
            keys: entry.key,
            secondary_keys: entry.keysecondary,
            comment: entry.comment,
            content: entry.content,
            constant: entry.constant,
            selective: entry.selective,
            insertion_order: entry.order,
            enabled: !entry.disable,
            position: entry.position == 0 ? 'before_char' : 'after_char',
            use_regex: true, // ST keys are always regex
            extensions: {
                ...entry.extensions,
                position: entry.position,
                exclude_recursion: entry.excludeRecursion,
                display_index: entry.displayIndex,
                probability: entry.probability ?? null,
                useProbability: entry.useProbability ?? false,
                depth: entry.depth ?? 4,
                selectiveLogic: entry.selectiveLogic ?? 0,
                outlet_name: entry.outletName ?? '',
                group: entry.group ?? '',
                group_override: entry.groupOverride ?? false,
                group_weight: entry.groupWeight ?? null,
                prevent_recursion: entry.preventRecursion ?? false,
                delay_until_recursion: entry.delayUntilRecursion ?? false,
                scan_depth: entry.scanDepth ?? null,
                match_whole_words: entry.matchWholeWords ?? null,
                use_group_scoring: entry.useGroupScoring ?? false,
                case_sensitive: entry.caseSensitive ?? null,
                automation_id: entry.automationId ?? '',
                role: entry.role ?? 0,
                vectorized: entry.vectorized ?? false,
                sticky: entry.sticky ?? null,
                cooldown: entry.cooldown ?? null,
                delay: entry.delay ?? null,
                match_persona_description: entry.matchPersonaDescription ?? false,
                match_character_description: entry.matchCharacterDescription ?? false,
                match_character_personality: entry.matchCharacterPersonality ?? false,
                match_character_depth_prompt: entry.matchCharacterDepthPrompt ?? false,
                match_scenario: entry.matchScenario ?? false,
                match_creator_notes: entry.matchCreatorNotes ?? false,
                triggers: entry.triggers ?? [],
                ignore_budget: entry.ignoreBudget ?? false,
            },
        };

        result.entries.push(originalEntry);
    }

    return result;
}

/**
 * Import a character from a YAML file.
 * @param {string} uploadPath Path to the uploaded file
 * @param {SignedInUser} user
 * @param {string|undefined} preservedFileName Preserved file name
 * @returns {Promise<string>} Internal name of the character
 */
async function importFromYaml(uploadPath, user, preservedFileName) {
    const fileText = fs.readFileSync(uploadPath, 'utf8');
    fs.unlinkSync(uploadPath);
    const yamlData = yaml.parse(fileText);
    console.info('Importing from YAML');
    yamlData.name = sanitize(yamlData.name);
    const fileName = preservedFileName || (await getPngName(yamlData.name, user.directories));
    let char = convertToV2(
        {
            name: yamlData.name,
            description: yamlData.context ?? '',
            first_mes: yamlData.greeting ?? '',
            create_date: new Date().toISOString(),
            chat: `${yamlData.name} - ${humanizedDateTime()}`,
            personality: '',
            creatorcomment: '',
            avatar: 'none',
            mes_example: '',
            scenario: '',
            talkativeness: 0.5,
            creator: '',
            tags: '',
        },
        user.directories,
    );
    await writeCharacterData(DEFAULT_AVATAR_PATH, JSON.stringify(char), fileName, user);
    return fileName;
}

/**
 * Imports a character card from CharX (ZIP) file.
 * @param {string} uploadPath
 * @param {SignedInUser} user
 * @param {string|undefined} preservedFileName Preserved file name
 * @returns {Promise<string>} Internal name of the character
 */
async function importFromCharX(uploadPath, user, preservedFileName) {
    const fileBuffer = fs.readFileSync(uploadPath);
    // Create a properly-sized ArrayBuffer (Node's buffer pool can cause oversized .buffer)
    const data = getArrayBufferSlice(fileBuffer);
    fs.unlinkSync(uploadPath);

    const parser = new CharXParser(data);
    const { card, avatar, auxiliaryAssets, extractedBuffers } = await parser.parse();

    // Apply standard character transformations
    if (card.data?.name) {
        card.data.name = sanitize(card.data.name);
    }
    card.name = sanitize(card.data?.name || card.name);
    let processedCard = readFromV2(card);
    unsetPrivateFields(processedCard);
    processedCard.create_date = new Date().toISOString();

    const fileName = preservedFileName || (await getPngName(processedCard.name, user.directories));
    // Use the actual character name for asset folders, not the unique filename
    // ST's sprite system looks up by character name, not PNG filename
    const characterFolder = processedCard.name;

    // The card first: its assets replace the ones the character already has, so they wait until it is saved.
    await writeCharacterData(avatar, JSON.stringify(processedCard), fileName, user);

    if (auxiliaryAssets.length > 0) {
        try {
            const summary = persistCharXAssets(auxiliaryAssets, extractedBuffers, user.directories, characterFolder);
            if (summary.sprites || summary.backgrounds || summary.misc) {
                console.log(
                    `CharX: Imported ${summary.sprites} sprite(s), ${summary.backgrounds} background(s), ${summary.misc} misc asset(s) for ${characterFolder}`,
                );
            }
        } catch (error) {
            console.warn(`CharX: Failed to persist auxiliary assets for ${characterFolder}`, error);
        }
    }

    return fileName;
}

/**
 * @param {string} uploadPath
 * @param {SignedInUser} user
 * @param {string|undefined} preservedFileName
 * @param {string} userName Persona to use in imported chats
 */
async function importFromByaf(uploadPath, user, preservedFileName, userName) {
    const data = getArrayBufferSlice(await fsPromises.readFile(uploadPath));
    await fsPromises.unlink(uploadPath);
    console.info('Importing from BYAF');

    const byafData = await new ByafParser(data).parse();
    const card = readFromV2(byafData.card);
    const fileName =
        preservedFileName ||
        (await getPngName(
            sanitize(byafData.character.displayName || card.name, { replacement: sanitizeSafeCharacterReplacements }),
            user.directories,
        ));

    // Don't import chats and images if the character is being replaced or updated, instead of newly imported.
    if (!preservedFileName) {
        /**
         * @param {import('../byaf.ts').ByafScenario} scenario
         */
        const createChatAsCurrentPersona = (scenario) => {
            const chatName = sanitize(`${scenario.title || card.name} - ${humanizedDateTime()} imported.jsonl`, {
                replacement: sanitizeSafeCharacterReplacements,
            });
            const filePath = path.join(user.directories.chats, path.basename(fileName), chatName);
            const dir = path.dirname(filePath);
            if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
            writeFileAtomicSync(
                filePath,
                ByafParser.getChatFromScenario(scenario, userName, card.name, byafData.chatBackgrounds),
                'utf8',
            );
            console.log(`Created ${chatName} chat from BYAF import`);
            return chatName;
        };

        // Upload backgrounds
        for (const bg of byafData.chatBackgrounds) {
            const extension = path.extname(bg.paths?.[0]) || '.png';
            const baseName = `${path.basename(fileName)}_bg`;
            const filePath = path.join(user.directories.userImages, fileName);
            if (!fs.existsSync(filePath)) fs.mkdirSync(filePath, { recursive: true });
            if (Buffer.isBuffer(bg.data)) {
                const file = await freeImageName(baseName, filePath, extension);
                const newFile = `${file}${extension}`;
                writeFileAtomicSync(path.join(filePath, newFile), bg.data);
                bg.name = clientRelativePath(user.directories.root, path.join(filePath, newFile)); // Update background name to the new file
                console.log(`Created ${newFile} background from BYAF import`);
            }
        }

        const chats = [];
        // Create chats for each scenario
        if (Array.isArray(byafData.scenarios)) {
            for (const scenario of byafData.scenarios) {
                chats.push(createChatAsCurrentPersona(scenario));
            }
        }

        // Update the default chat if there are any so we open to an existing chat instead of creating a new one and opening that.
        if (chats.length > 0) {
            card.chat = path.basename(chats[0], path.extname(chats[0]));
        }

        // Save alternate icons for the character. They need a folder named after the character.
        const altImagesName = sanitize(card.name);
        for (const icon of altImagesName ? byafData.images.slice(1) : []) {
            // BYAF does not support character expressions, so using the same structure will not result in conflicts,
            // even if the expression system did not tolerate additional icons that are not mapped to expressions.
            // This will not yet allow changing icons within the UI but at least the icons will be available for manual selection, rather than being lost.
            const altImagesFolder = path.join(user.directories.characters, altImagesName);
            if (!fs.existsSync(altImagesFolder)) fs.mkdirSync(altImagesFolder, { recursive: true });
            const extension = path.extname(icon.filename) || '.png';
            if (Buffer.isBuffer(icon.image)) {
                const label = sanitize(icon.label, { replacement: sanitizeSafeCharacterReplacements }) || 'alt';
                const file = await freeImageName(label, altImagesFolder, extension);
                writeFileAtomicSync(path.join(altImagesFolder, `${file}${extension}`), icon.image);
                console.log(`Created ${file}${extension} alternate icon from BYAF import`);
            }
        }
    }

    await writeCharacterData(byafData.images[0].image, JSON.stringify(card), fileName, user);

    return fileName;
}

/**
 * Import a character from a JSON file.
 * @param {string} uploadPath Path to the uploaded file
 * @param {SignedInUser} user
 * @param {string|undefined} preservedFileName Preserved file name
 * @returns {Promise<string>} Internal name of the character
 */
async function importFromJson(uploadPath, user, preservedFileName) {
    const data = fs.readFileSync(uploadPath, 'utf8');
    fs.unlinkSync(uploadPath);

    let jsonData = JSON.parse(data);

    if (jsonData.spec !== undefined) {
        console.info(`Importing from ${jsonData.spec} json`);
        importRisuSprites(user.directories, jsonData);
        unsetPrivateFields(jsonData);
        if (jsonData.data?.name) {
            jsonData.data.name = sanitize(jsonData.data.name);
        }
        jsonData.name = sanitize(jsonData.data?.name || jsonData.name);
        jsonData = readFromV2(jsonData);
        jsonData.create_date = new Date().toISOString();
        const pngName = preservedFileName || (await getPngName(jsonData.name, user.directories));
        const char = JSON.stringify(jsonData);
        await writeCharacterData(DEFAULT_AVATAR_PATH, char, pngName, user);
        return pngName;
    } else if (jsonData.name !== undefined) {
        console.info('Importing from v1 json');
        jsonData.name = sanitize(jsonData.name);
        if (jsonData.creator_notes) {
            jsonData.creator_notes = jsonData.creator_notes.replace("Creator's notes go here.", '');
        }
        const pngName = preservedFileName || (await getPngName(jsonData.name, user.directories));
        let char = {
            name: jsonData.name,
            description: jsonData.description ?? '',
            creatorcomment: jsonData.creatorcomment ?? jsonData.creator_notes ?? '',
            personality: jsonData.personality ?? '',
            first_mes: jsonData.first_mes ?? '',
            avatar: 'none',
            chat: jsonData.name + ' - ' + humanizedDateTime(),
            mes_example: jsonData.mes_example ?? '',
            scenario: jsonData.scenario ?? '',
            create_date: new Date().toISOString(),
            talkativeness: jsonData.talkativeness ?? 0.5,
            creator: jsonData.creator ?? '',
            tags: jsonData.tags ?? '',
        };
        char = convertToV2(char, user.directories);
        let charJSON = JSON.stringify(char);
        await writeCharacterData(DEFAULT_AVATAR_PATH, charJSON, pngName, user);
        return pngName;
    } else if (jsonData.char_name !== undefined) {
        //json Pygmalion notepad
        console.info('Importing from gradio json');
        jsonData.char_name = sanitize(jsonData.char_name);
        if (jsonData.creator_notes) {
            jsonData.creator_notes = jsonData.creator_notes.replace("Creator's notes go here.", '');
        }
        const pngName = preservedFileName || (await getPngName(jsonData.char_name, user.directories));
        let char = {
            name: jsonData.char_name,
            description: jsonData.char_persona ?? '',
            creatorcomment: jsonData.creatorcomment ?? jsonData.creator_notes ?? '',
            personality: '',
            first_mes: jsonData.char_greeting ?? '',
            avatar: 'none',
            chat: jsonData.name + ' - ' + humanizedDateTime(),
            mes_example: jsonData.example_dialogue ?? '',
            scenario: jsonData.world_scenario ?? '',
            create_date: new Date().toISOString(),
            talkativeness: jsonData.talkativeness ?? 0.5,
            creator: jsonData.creator ?? '',
            tags: jsonData.tags ?? '',
        };
        char = convertToV2(char, user.directories);
        const charJSON = JSON.stringify(char);
        await writeCharacterData(DEFAULT_AVATAR_PATH, charJSON, pngName, user);
        return pngName;
    }

    return '';
}

/**
 * Import a character from a PNG file.
 * @param {string} uploadPath Path to the uploaded file
 * @param {SignedInUser} user
 * @param {string|undefined} preservedFileName Preserved file name
 * @returns {Promise<string>} Internal name of the character
 */
async function importFromPng(uploadPath, user, preservedFileName) {
    const imgData = await readCharacterData(uploadPath);
    if (imgData === undefined) throw new Error('Failed to read character data');

    let jsonData = JSON.parse(imgData);

    if (jsonData.data?.name) {
        jsonData.data.name = sanitize(jsonData.data.name);
    }
    jsonData.name = sanitize(jsonData.data?.name || jsonData.name);
    const pngName = preservedFileName || (await getPngName(jsonData.name, user.directories));

    if (jsonData.spec !== undefined) {
        console.info(`Found a ${jsonData.spec} character file.`);
        importRisuSprites(user.directories, jsonData);
        unsetPrivateFields(jsonData);
        jsonData = readFromV2(jsonData);
        jsonData.create_date = new Date().toISOString();
    } else if (jsonData.name !== undefined) {
        console.info('Found a v1 character file.');

        if (jsonData.creator_notes) {
            jsonData.creator_notes = jsonData.creator_notes.replace("Creator's notes go here.", '');
        }

        jsonData = convertToV2(
            {
                name: jsonData.name,
                description: jsonData.description ?? '',
                creatorcomment: jsonData.creatorcomment ?? jsonData.creator_notes ?? '',
                personality: jsonData.personality ?? '',
                first_mes: jsonData.first_mes ?? '',
                avatar: 'none',
                chat: jsonData.name + ' - ' + humanizedDateTime(),
                mes_example: jsonData.mes_example ?? '',
                scenario: jsonData.scenario ?? '',
                create_date: new Date().toISOString(),
                talkativeness: jsonData.talkativeness ?? 0.5,
                creator: jsonData.creator ?? '',
                tags: jsonData.tags ?? '',
            },
            user.directories,
        );
    } else {
        return '';
    }

    try {
        await writeCharacterData(uploadPath, JSON.stringify(jsonData), pngName, user);
    } finally {
        fs.unlinkSync(uploadPath);
    }
    return pngName;
}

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
 * @param {(c: import('../routing.js').Context) => Response | Promise<Response>} handler
 * @returns {(c: import('../routing.js').Context) => Promise<Response>}
 */
export const inTurn = (handler) => (c) => inCharactersTurn(getUser(c).directories.root, () => handler(c));

/**
 * @param {string} uploadPath
 * @param {string} data Card JSON
 * @param {string} name Target filename without its extension
 * @param {SignedInUser} user
 * @param {Crop} [crop]
 */
async function writeUploadedPicture(uploadPath, data, name, user, crop) {
    try {
        await writeCharacterData(uploadPath, data, name, user, { crop });
    } finally {
        fs.unlinkSync(uploadPath);
    }
}

router.post(
    '/create',
    validateFileName('file_name'),
    inTurn(async (c) => {
        const body = getBody(c);
        const upload = getUpload(c);
        const user = getUser(c);
        try {
            if (!body) return sendStatus(c, 400);

            body.ch_name = sanitize(body.ch_name);

            const char = JSON.stringify(charaFormatData(body, user.directories));
            const internalName = body.file_name || (await getPngName(body.ch_name, user.directories));
            const avatarName = `${internalName}.png`;
            const chatsPath = path.join(user.directories.chats, internalName);

            if (!fs.existsSync(chatsPath)) fs.mkdirSync(chatsPath);

            if (upload) {
                await writeUploadedPicture(upload.path, char, internalName, user, tryParse(getQuery(c).crop));
            } else {
                await writeCharacterData(DEFAULT_AVATAR_PATH, char, internalName, user);
            }
            return send(c, avatarName);
        } catch (err) {
            console.error(err);
            return sendStatus(c, 500);
        }
    }),
);

router.post(
    '/rename',
    validateAvatarUrl,
    inTurn(async (c) => {
        const body = getBody(c);
        const user = getUser(c);
        const { avatar_url: oldAvatarName, new_name: requestedName } = body;

        // A value that is not a string, such as an object, would make the path functions throw.
        if (
            !oldAvatarName ||
            typeof oldAvatarName !== 'string' ||
            !requestedName ||
            typeof requestedName !== 'string'
        ) {
            return sendStatus(c, 400);
        }

        // Everything that can throw is inside the try: an error thrown outside it would stop the server.
        try {
            const newName = sanitize(requestedName);
            // With no character that a file name allows, the card would be saved as `.png`, which is not listed.
            if (!newName) {
                return sendStatus(c, 400);
            }

            const oldInternalName = path.parse(oldAvatarName).name;
            const newInternalName = await getPngName(newName, user.directories, { freeChats: true });
            const newAvatarName = `${newInternalName}.png`;

            const oldAvatarPath = path.join(user.directories.characters, oldAvatarName);

            const oldChatsPath = path.join(user.directories.chats, oldInternalName);
            const newChatsPath = path.join(user.directories.chats, newInternalName);

            // Read old file, replace name in it
            const rawOldData = await readCharacterData(oldAvatarPath);
            if (rawOldData === undefined) throw new Error('Failed to read character file');

            const oldData = getCharaCardV2(JSON.parse(rawOldData), user.directories);
            _.set(oldData, 'data.name', newName);
            _.set(oldData, 'name', newName);
            const newData = JSON.stringify(oldData);

            // Write data to new location. If this fails, the chats and the old file stay where they are.
            await writeCharacterData(oldAvatarPath, newData, newInternalName, user, { stored: true });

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

router.post(
    '/edit',
    validateAvatarUrl,
    inTurn(async (c) => {
        const body = getBody(c);
        const upload = getUpload(c);
        const user = getUser(c);
        if (!body) {
            console.warn('Error: no response body detected');
            return send(c, 'Error: no response body detected', 400);
        }

        if (body.ch_name === '' || body.ch_name === undefined || body.ch_name === '.') {
            console.warn('Error: invalid name.');
            return send(c, 'Error: invalid name.', 400);
        }

        let char = charaFormatData(body, user.directories);
        char.chat = body.chat;
        char.create_date = body.create_date;
        char = JSON.stringify(char);
        const targetFile = body.avatar_url.replace('.png', '');

        try {
            if (!upload) {
                const avatarPath = path.join(user.directories.characters, body.avatar_url);
                await writeCharacterData(avatarPath, char, targetFile, user, { stored: true });
            } else {
                await writeUploadedPicture(upload.path, char, targetFile, user, tryParse(getQuery(c).crop));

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
        const body = getBody(c);
        const upload = getUpload(c);
        const user = getUser(c);
        try {
            if (!upload) {
                return send(c, 'Error: no file uploaded', 400);
            }

            if (!body || !body.avatar_url) {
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
            const fileName = body.avatar_url.replace('.png', '');
            await writeUploadedPicture(uploadPath, data, fileName, user, crop);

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
 * @type {string}
 */
const UNSET_SENTINEL = '__@@UNSET@@__';

/** Maximum number of characters processed in parallel during bulk merge */
const BULK_MERGE_CONCURRENCY = 10;

/**
 * Recursively walks `source` and removes any key from `target` whose
 * corresponding value in `source` equals the {@link UNSET_SENTINEL}.
 * Called after {@link deepMerge} so that the sentinel gets replaced by
 * an actual key deletion.
 * @param {object} target The merged character object to clean up
 * @param {object} source The original update payload (pre-merge clone)
 */
function processUnsetSentinels(target, source) {
    for (const key of Object.keys(source)) {
        if (source[key] === UNSET_SENTINEL) {
            _.unset(target, key);
        } else if (_.isPlainObject(source[key]) && _.isPlainObject(target[key])) {
            processUnsetSentinels(target[key], source[key]);
        }
    }
}

/**
 * Reads a character card, applies a merge update (with sentinel-based
 * unsetting), validates the result, and writes it back.
 * @param {string} avatarPath Full path to the character PNG
 * @param {string} avatar     Avatar filename (e.g. "char.png")
 * @param {object} updateData The merge payload to apply
 * @param {SignedInUser} user
 * @param {((data: any) => boolean) | null} [shouldSkip] Optional function to determine if a character should be skipped based on its original data (used for bulk merge filtering)
 * @returns {Promise<{ok: boolean, error?: string, skipped?: boolean}>} Result of the merge operation, including any validation error
 */
async function mergeCharacterUpdate(avatarPath, avatar, updateData, user, shouldSkip = null) {
    const pngStringData = await readCharacterData(avatarPath);
    if (!pngStringData) {
        return { ok: false, error: 'Invalid character file' };
    }

    let character = JSON.parse(pngStringData);

    if (typeof shouldSkip === 'function' && shouldSkip(character)) {
        return { ok: false, skipped: true };
    }

    const update = _.cloneDeep(updateData);
    _.unset(update, 'json_data');
    _.unset(character, 'json_data');

    character = deepMerge(character, update);
    processUnsetSentinels(character, update);

    const validator = new TavernCardValidator(character);
    //Accept either V1 or V2.
    if (!validator.validate()) {
        return { ok: false, error: validator.lastValidationError ?? 'Validation failed' };
    }

    const targetImg = avatar.replace('.png', '');
    await writeCharacterData(avatarPath, JSON.stringify(character), targetImg, user, { stored: true });
    return { ok: true };
}

/**
 * Handle a POST request to edit character properties.
 *
 * Operates in two modes depending on the request body:
 *
 * **Single mode** (default behavior) — when `avatar` (string) is present:
 *   Merges the request body with the selected character and validates the
 *   result against TavernCard V1 or V2.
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
    const body = getBody(c);
    const user = getUser(c);
    /**
     * Runs a task in a turn of this user. A request for many characters takes a turn for each batch and not one for
     * all of them, so that the other requests of the user do not wait for the whole of it.
     * @template T
     * @param {() => Promise<T>} task
     * @returns {Promise<T>}
     */
    const runInTurn = (task) => inCharactersTurn(user.directories.root, task);

    try {
        // ── Bulk mode: avatars array is present ──────────────────
        if (Array.isArray(body.avatars)) {
            const { avatars, data, filter } = body;

            if (!_.isPlainObject(data)) {
                return send(c, { message: 'No valid update data provided.' }, 400);
            }

            for (const avatar of avatars) {
                if (
                    typeof avatar !== 'string' ||
                    forbiddenRegExp.test(avatar) ||
                    path.extname(avatar).toLowerCase() !== '.png'
                ) {
                    return send(c, { message: `Invalid avatar filename: ${avatar}` }, 400);
                }
            }

            const updated = [];
            const skipped = [];
            const failed = [];

            /**
             * Process a single character in bulk: read, filter, merge, validate, write.
             * @param {string} avatar Avatar filename
             */
            const processOne = async (avatar) => {
                const avatarPath = path.join(user.directories.characters, avatar);

                try {
                    /** @type {(character: object) => boolean} */
                    let shouldSkip = () => false;

                    // Apply optional server-side filter before updating the card
                    if (filter && typeof filter.path === 'string') {
                        shouldSkip = (character) => {
                            const value = _.get(character, filter.path);
                            return value === undefined;
                        };
                    }

                    const result = await mergeCharacterUpdate(avatarPath, avatar, data, user, shouldSkip);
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
             * @param {string[]} targets Avatar filenames of the whole request
             * @param {number} start Where the batch starts in them
             */
            const processBatch = (targets, start) =>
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
        const avatarPath = path.join(user.directories.characters, body.avatar);

        const result = await runInTurn(() => mergeCharacterUpdate(avatarPath, body.avatar, body, user));
        if (result.ok) {
            return sendStatus(c, 200);
        }
        console.warn(result.error);
        return send(c, { message: `Validation failed for ${body.avatar}`, error: result.error }, 400);
    } catch (exception) {
        console.error(exception);
        return send(c, { message: 'Unexpected error while saving character.', error: exception.toString() }, 500);
    }
});

router.post(
    '/delete',
    validateAvatarUrl,
    inTurn(async (c) => {
        const body = getBody(c);
        const { directories } = getUser(c);
        if (!body || !body.avatar_url) {
            return sendStatus(c, 400);
        }

        if (body.avatar_url !== sanitize(body.avatar_url)) {
            console.error('Malicious filename prevented');
            return sendStatus(c, 403);
        }

        const avatarPath = path.join(directories.characters, body.avatar_url);
        if (!fs.existsSync(avatarPath)) {
            return sendStatus(c, 400);
        }

        fs.unlinkSync(avatarPath);
        invalidateThumbnail(directories, 'avatar', body.avatar_url);
        const chatFolder = body.avatar_url.replace('.png', '');

        if (!chatFolder.length) {
            console.error('Malicious dirname prevented');
            return sendStatus(c, 403);
        }

        if (body.delete_chats == true) {
            try {
                await fs.promises.rm(path.join(directories.chats, sanitize(chatFolder)), {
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
        const processingPromises = pngFiles.map((file) =>
            processCharacter(file, directories, { shallow: useShallowCharacters }),
        );
        const data = (await Promise.all(processingPromises)).filter((card) => card.name);
        return send(c, data);
    } catch (err) {
        console.error(err);
        const isRangeError = err instanceof RangeError;
        return send(c, { overflow: isRangeError, error: true }, 500);
    }
});

router.post('/get', validateAvatarUrl, async (c) => {
    const body = getBody(c);
    const { directories } = getUser(c);
    try {
        if (!body) return sendStatus(c, 400);
        const item = body.avatar_url;
        const filePath = path.join(directories.characters, item);

        if (!fs.existsSync(filePath)) {
            return sendStatus(c, 404);
        }

        const data = await processCharacter(item, directories, { shallow: false });

        return send(c, data);
    } catch (err) {
        console.error(err);
        return sendStatus(c, 500);
    }
});

router.post('/chats', validateAvatarUrl, async (c) => {
    const body = getBody(c);
    const { directories } = getUser(c);
    try {
        if (!body) return sendStatus(c, 400);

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

/**
 * Gets the name for the uploaded PNG file.
 * @param {string} file File name
 * @param {import('../users.js').UserDirectoryList} directories User directories
 * @param {object} [options]
 * @param {boolean} [options.freeChats] Whether the name also needs a chats folder that does not exist. A rename moves
 * the character's chats there, where a new card takes the chats that a deleted character of its name left.
 * @returns {Promise<string>} The name for the uploaded PNG file
 */
function getPngName(file, directories, { freeChats = false } = {}) {
    return freeImageName(sanitize(file), directories.characters, '.png', {
        card: true,
        chats: freeChats ? directories.chats : undefined,
    });
}

/**
 * Cards use Mira.png, Mira1.png, … and BYAF pictures use happy (1).png, happy (2).png, …
 * Check in batches so a long run of occupied names lets other requests run between batches.
 * The caller keeps its turn for this user's cards throughout.
 * @param {string} base
 * @param {string} folder
 * @param {string} extension
 * @param {{card?: boolean, chats?: string}} [options]
 * @returns {Promise<string>}
 */
async function freeImageName(base, folder, extension, { card = false, chats } = {}) {
    /** @param {string} name */
    const isTaken = (name) =>
        fs.existsSync(path.join(folder, name + extension)) ||
        (chats !== undefined && fs.existsSync(path.join(chats, name)));
    const batch = 256;
    for (let start = card ? 0 : 1; ; start += batch) {
        const name = getUniqueName(base, isTaken, {
            nameBuilder: card ? (stem, i) => (i === 0 ? stem : stem + i) : undefined,
            startIndex: start,
            maxTries: batch,
        });
        if (name !== null) return name;
        await setImmediate();
    }
}

const formatImportFunctions = {
    yaml: importFromYaml,
    yml: importFromYaml,
    json: importFromJson,
    png: importFromPng,
    charx: importFromCharX,
    byaf: importFromByaf,
};

router.post(
    '/import',
    inTurn(async (c) => {
        const body = getBody(c);
        const upload = getUpload(c);
        const user = getUser(c);
        if (!body || !upload) return sendStatus(c, 400);

        const format = body.file_type;
        const name = body.preserved_name;
        const preservedFileName = typeof name === 'string' && name.length > 0 ? path.parse(name).name : undefined;

        try {
            const importFunction = formatImportFunctions[format];

            if (!importFunction) {
                throw new Error(`Unsupported format: ${format}`);
            }

            const fileName = await importFunction(upload.path, user, preservedFileName, body.user_name);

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

/** @param {string} tail The part of the filename after the last underscore */
function parseCopyNumber(tail) {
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
        const body = getBody(c);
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
                    if (error.code === 'EEXIST') continue;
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
    const body = getBody(c);
    const { directories } = getUser(c);
    try {
        if (!body.format || !body.avatar_url) {
            return sendStatus(c, 400);
        }

        const filename = path.join(directories.characters, sanitize(body.avatar_url));

        if (!fs.existsSync(filename)) {
            return sendStatus(c, 404);
        }

        switch (body.format) {
            case 'png': {
                const rawBuffer = await fsPromises.readFile(filename);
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
                    if (json === undefined) return sendStatus(c, 400);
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
