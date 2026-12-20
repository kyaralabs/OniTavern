import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import mime from 'mime-types';
import { createRouter, getBody, getQuery, getUser, sendJson, sendStatus } from '../routing.js';
import { getSettingsBackupFilePrefix } from '../settings-snapshots.ts';
import { CHAT_BACKUPS_PREFIX } from './chats.js';
import { groupChatFileStem } from './groups.ts';
import { isPathUnderParent, tryParse } from '../util.ts';
import { SETTINGS_FILE } from '../constants.ts';

const sha256 = (str) => crypto.createHash('sha256').update(str).digest('hex');

/**
 * @typedef {object} DataMaidSanitizedRecord - The entry excluding the sensitive paths.
 * @property {string} name - The name of the file.
 * @property {string} hash - The SHA-256 hash of the file path.
 * @property {string} [parent] - The name of the parent directory, if applicable.
 * @property {number} [size] - The size of the file in bytes, if available.
 * @property {number} [mtime] - The last modification time of the file, if available.
 */

/**
 * @typedef {object} DataMaidSanitizedReport - The report containing loose user data.
 * @property {DataMaidSanitizedRecord[]} images - List of sanitized loose user images
 * @property {DataMaidSanitizedRecord[]} files - List of sanitized loose user files
 * @property {DataMaidSanitizedRecord[]} chats - List of sanitized loose character chats
 * @property {DataMaidSanitizedRecord[]} groupChats - List of sanitized loose group chats
 * @property {DataMaidSanitizedRecord[]} avatarThumbnails - List of sanitized loose avatar thumbnails
 * @property {DataMaidSanitizedRecord[]} backgroundThumbnails - List of sanitized loose background thumbnails
 * @property {DataMaidSanitizedRecord[]} personaThumbnails - List of sanitized loose persona thumbnails
 * @property {DataMaidSanitizedRecord[]} chatBackups - List of sanitized chat backups
 * @property {DataMaidSanitizedRecord[]} settingsBackups - List of sanitized settings backups
 */

/**
 * @typedef {object} DataMaidMessage - The chat message object.
 * @property {DataMaidMessageExtra} [extra] - The extra data object.
 * @property {DataMaidChatMetadata} [chat_metadata] - The chat metadata object.
 */

/**
 * @typedef {object} DataMaidFile - The file object.
 * @property {string} url - The file URL
 */

/**
 * @typedef {object} DataMaidMedia - The media object.
 * @property {string} url - The media URL
 */

/**
 * @typedef {object} DataMaidChatMetadata - The chat metadata object.
 * @property {DataMaidFile[]} [attachments] - The array of attachments, if any.
 * @property {string[]} [chat_backgrounds] - The array of chat background image links, if any.
 */

/**
 * @typedef {object} DataMaidMessageExtra - The extra data object.
 * @property {string} [image] - The link to the image, if any - DEPRECATED, use `media` instead.
 * @property {string} [video] - The link to the video, if any - DEPRECATED, use `media` instead.
 * @property {string[]} [image_swipes] - The links to the image swipes, if any - DEPRECATED, use `media` instead.
 * @property {DataMaidMedia[]} [media] - The links to the media, if any.
 * @property {DataMaidFile} [file] - The file object, if any - DEPRECATED, use `files` instead.
 * @property {DataMaidFile[]} [files] - The array of file objects, if any.
 */

/**
 * @typedef {keyof DataMaidSanitizedReport} Category
 * @typedef {{path: string, category: Category, size?: number, mtime?: number}} ScannedFile
 * @typedef {{handle: string, paths: Map<string, ScannedFile>}} DataMaidTokenEntry
 */

/**
 * Service for detecting and managing loose user data files.
 * Helps identify orphaned files that are no longer referenced by the application.
 */
export class DataMaidService {
    /**
     * @type {Map<string, DataMaidTokenEntry>} Map clean-up tokens to user IDs
     */
    static TOKENS = new Map();

    /**
     * Creates a new DataMaidService instance for a specific user.
     * @param {string} handle - The user's handle.
     * @param {import('../users.ts').UserDirectoryList} directories - List of user directories to scan for loose data.
     */
    constructor(handle, directories) {
        this.handle = handle;
        this.directories = directories;
    }

    // The report can show partial results after a read error. Deletion needs a complete reference check.
    #referenceReadFailed = false;

    /** @type {Record<Category, () => Promise<string[]>>} */
    #collect = {
        images: () => this.#collectImages(),
        files: () => this.#collectFiles(),
        chats: () => this.#collectChats(),
        groupChats: () => this.#collectGroupChats(),
        avatarThumbnails: () => this.#collectAvatarThumbnails(),
        backgroundThumbnails: () => this.#collectBackgroundThumbnails(),
        personaThumbnails: () => this.#collectPersonaThumbnails(),
        chatBackups: () => this.#collectChatBackups(),
        settingsBackups: () => this.#collectSettingsBackups(),
    };

    /** Keep the paths private and remember the same size and time the user sees. */
    async generateReport() {
        const report = /** @type {DataMaidSanitizedReport} */ ({});
        /** @type {Map<string, ScannedFile>} */
        const paths = new Map();
        for (const category of /** @type {Category[]} */ (Object.keys(this.#collect))) {
            const files = await this.#collect[category]();
            const withParent = category === 'images' || category === 'chats';
            report[category] = await Promise.all(
                files.map(async (file) => {
                    const stat = fs.existsSync(file) ? await fs.promises.stat(file) : null;
                    const hash = sha256(file);
                    const size = stat?.size;
                    const mtime = stat?.mtimeMs;
                    paths.set(hash, { path: file, category, size, mtime });
                    return {
                        name: path.basename(file),
                        hash,
                        parent: withParent ? path.basename(path.dirname(file)) : undefined,
                        size,
                        mtime,
                    };
                }),
            );
        }
        return { report, token: DataMaidService.generateToken(this.handle, paths) };
    }

    /**
     * Reuse the scan rules once per selected category. A file can gain a reference
     * without changing on disk, or change on disk and still be loose.
     * @param {ScannedFile[]} files
     */
    async stillLoose(files) {
        const loose = new Set();
        for (const category of new Set(files.map((file) => file.category))) {
            for (const file of await this.#collect[category]()) {
                loose.add(file);
            }
        }

        return (
            !this.#referenceReadFailed &&
            files.every((file) => loose.has(file.path) && isPathUnderParent(this.directories.root, file.path))
        );
    }

    /**
     * Collects loose user images from the provided directories.
     * Images are considered loose if they exist in the user images directory
     * but are not referenced in any chat messages.
     * @returns {Promise<string[]>} List of paths to loose user images
     */
    async #collectImages() {
        const result = [];

        try {
            const messages = await this.#parseAllChats(
                (x) =>
                    !!x?.extra?.image ||
                    !!x?.extra?.video ||
                    Array.isArray(x?.extra?.image_swipes) ||
                    Array.isArray(x?.extra?.media),
            );
            const knownImages = new Set();
            for (const message of messages) {
                if (message?.extra?.image) {
                    knownImages.add(message.extra.image);
                }
                if (message?.extra?.video) {
                    knownImages.add(message.extra.video);
                }
                if (Array.isArray(message?.extra?.image_swipes)) {
                    for (const swipe of message.extra.image_swipes) {
                        knownImages.add(swipe);
                    }
                }
                if (Array.isArray(message?.extra?.media)) {
                    for (const media of message.extra.media) {
                        if (media?.url) {
                            knownImages.add(media.url);
                        }
                    }
                }
            }
            const metadata = await this.#parseAllMetadata(
                (x) => Array.isArray(x?.chat_backgrounds) && x.chat_backgrounds.length > 0,
            );
            for (const meta of metadata) {
                if (Array.isArray(meta?.chat_backgrounds)) {
                    for (const background of meta.chat_backgrounds) {
                        if (background) {
                            knownImages.add(background);
                        }
                    }
                }
            }
            const knownImageFullPaths = new Set();
            knownImages.forEach((image) => {
                if (image.startsWith('http') || image.startsWith('data:')) {
                    return; // Skip URLs and data URIs
                }
                knownImageFullPaths.add(path.normalize(path.join(this.directories.root, image)));
            });
            const images = await fs.promises.readdir(this.directories.userImages, { withFileTypes: true });
            for (const dirent of images) {
                const direntPath = path.join(dirent.parentPath, dirent.name);
                if (dirent.isFile() && !knownImageFullPaths.has(direntPath)) {
                    result.push(direntPath);
                }
                if (dirent.isDirectory()) {
                    const subdirFiles = await fs.promises.readdir(direntPath, { withFileTypes: true });
                    for (const file of subdirFiles) {
                        const subdirFilePath = path.join(direntPath, file.name);
                        if (file.isFile() && !knownImageFullPaths.has(subdirFilePath)) {
                            result.push(subdirFilePath);
                        }
                    }
                }
            }
        } catch (error) {
            console.error('[Data Maid] Error collecting user images:', error);
        }

        return result;
    }

    /**
     * Collects loose user files from the provided directories.
     * Files are considered loose if they exist in the files directory
     * but are not referenced in chat messages, metadata, or settings.
     * @returns {Promise<string[]>} List of paths to loose user files
     */
    async #collectFiles() {
        const result = [];

        try {
            const messages = await this.#parseAllChats(
                (x) => !!x?.extra?.file?.url || (Array.isArray(x?.extra?.files) && x.extra.files.length > 0),
            );
            const knownFiles = new Set();
            for (const message of messages) {
                if (message?.extra?.file?.url) {
                    knownFiles.add(message.extra.file.url);
                }
                if (Array.isArray(message?.extra?.files)) {
                    for (const file of message.extra.files) {
                        if (file?.url) {
                            knownFiles.add(file.url);
                        }
                    }
                }
            }
            const metadata = await this.#parseAllMetadata(
                (x) => Array.isArray(x?.attachments) && x.attachments.length > 0,
            );
            for (const meta of metadata) {
                if (Array.isArray(meta?.attachments)) {
                    for (const attachment of meta.attachments) {
                        if (attachment?.url) {
                            knownFiles.add(attachment.url);
                        }
                    }
                }
            }
            const pathToSettings = path.join(this.directories.root, SETTINGS_FILE);
            try {
                const settingsContent = await fs.promises.readFile(pathToSettings, 'utf-8');
                /** @type {{extension_settings?: {attachments?: DataMaidFile[], character_attachments?: Record<string, DataMaidFile[]>}} | undefined} */
                const settings = tryParse(settingsContent);
                if (Array.isArray(settings?.extension_settings?.attachments)) {
                    for (const file of settings.extension_settings.attachments) {
                        if (file?.url) {
                            knownFiles.add(file.url);
                        }
                    }
                }
                if (typeof settings?.extension_settings?.character_attachments === 'object') {
                    for (const files of Object.values(settings.extension_settings.character_attachments)) {
                        if (!Array.isArray(files)) {
                            continue;
                        }
                        for (const file of files) {
                            if (file?.url) {
                                knownFiles.add(file.url);
                            }
                        }
                    }
                }
            } catch (error) {
                if (error.code !== 'ENOENT') {
                    this.#referenceReadFailed = true;
                    console.error('[Data Maid] Error reading settings file:', error);
                }
            }
            const knownFileFullPaths = new Set();
            knownFiles.forEach((file) => {
                knownFileFullPaths.add(path.normalize(path.join(this.directories.root, file)));
            });
            const files = await fs.promises.readdir(this.directories.files, { withFileTypes: true });
            for (const file of files) {
                const filePath = path.join(this.directories.files, file.name);
                if (file.isFile() && !knownFileFullPaths.has(filePath)) {
                    result.push(filePath);
                }
            }
        } catch (error) {
            console.error('[Data Maid] Error collecting user files:', error);
        }

        return result;
    }

    /**
     * Collects loose character chats from the provided directories.
     * Chat folders are considered loose if they don't have corresponding character files.
     * @returns {Promise<string[]>} List of paths to loose character chats
     */
    async #collectChats() {
        const result = [];

        try {
            const knownChatFolders = new Set();
            const characters = await fs.promises.readdir(this.directories.characters, { withFileTypes: true });
            for (const file of characters) {
                if (file.isFile() && path.parse(file.name).ext === '.png') {
                    knownChatFolders.add(file.name.replace('.png', ''));
                }
            }
            const chatFolders = await fs.promises.readdir(this.directories.chats, { withFileTypes: true });
            for (const folder of chatFolders) {
                if (folder.isDirectory() && !knownChatFolders.has(folder.name)) {
                    const chatFiles = await fs.promises.readdir(path.join(this.directories.chats, folder.name), {
                        withFileTypes: true,
                    });
                    for (const file of chatFiles) {
                        if (file.isFile() && path.parse(file.name).ext === '.jsonl') {
                            result.push(path.join(this.directories.chats, folder.name, file.name));
                        }
                    }
                }
            }
        } catch (error) {
            console.error('[Data Maid] Error collecting character chats:', error);
        }

        return result;
    }

    /**
     * Collects loose group chats from the provided directories.
     * Group chat files are considered loose if they're not referenced by any group definition.
     * @returns {Promise<string[]>} List of paths to loose group chats
     */
    async #collectGroupChats() {
        const result = [];

        try {
            const groups = await fs.promises.readdir(this.directories.groups, { withFileTypes: true });
            /** @type {Set<string>} */
            const knownGroupChats = new Set();
            for (const file of groups) {
                if (file.isFile() && path.parse(file.name).ext === '.json') {
                    try {
                        const pathToFile = path.join(this.directories.groups, file.name);
                        const fileContent = await fs.promises.readFile(pathToFile, 'utf-8');
                        /** @type {import('./groups.ts').GroupFile | undefined} */
                        const groupData = tryParse(fileContent);
                        if (groupData?.chat_id != null) {
                            knownGroupChats.add(groupChatFileStem(groupData.chat_id));
                        }
                        if (Array.isArray(groupData?.chats)) {
                            for (const chat of groupData.chats) {
                                knownGroupChats.add(groupChatFileStem(chat));
                            }
                        }
                    } catch (error) {
                        this.#referenceReadFailed = true;
                        console.error(`[Data Maid] Error parsing group chat file ${file.name}:`, error);
                    }
                }
            }
            const groupChats = await fs.promises.readdir(this.directories.groupChats, { withFileTypes: true });
            for (const file of groupChats) {
                if (file.isFile() && path.parse(file.name).ext === '.jsonl') {
                    if (!knownGroupChats.has(path.parse(file.name).name)) {
                        result.push(path.join(this.directories.groupChats, file.name));
                    }
                }
            }
        } catch (error) {
            console.error('[Data Maid] Error collecting group chats:', error);
        }

        return result;
    }

    /**
     * Collects loose avatar thumbnails from the provided directories.
     * @returns {Promise<string[]>} List of paths to loose avatar thumbnails
     */
    async #collectAvatarThumbnails() {
        const result = [];

        try {
            const knownAvatars = new Set();
            const avatars = await fs.promises.readdir(this.directories.characters, { withFileTypes: true });
            for (const file of avatars) {
                if (file.isFile()) {
                    knownAvatars.add(file.name);
                }
            }
            const avatarThumbnails = await fs.promises.readdir(this.directories.thumbnailsAvatar, {
                withFileTypes: true,
            });
            for (const file of avatarThumbnails) {
                if (file.isFile() && !knownAvatars.has(file.name)) {
                    result.push(path.join(this.directories.thumbnailsAvatar, file.name));
                }
            }
        } catch (error) {
            console.error('[Data Maid] Error collecting avatar thumbnails:', error);
        }

        return result;
    }

    /**
     * Collects loose background thumbnails from the provided directories.
     * @returns {Promise<string[]>} List of paths to loose background thumbnails
     */
    async #collectBackgroundThumbnails() {
        const result = [];

        try {
            const knownBackgrounds = new Set();
            const backgrounds = await fs.promises.readdir(this.directories.backgrounds, { withFileTypes: true });
            for (const file of backgrounds) {
                if (file.isFile()) {
                    knownBackgrounds.add(file.name);
                }
            }
            const backgroundThumbnails = await fs.promises.readdir(this.directories.thumbnailsBg, {
                withFileTypes: true,
            });
            for (const file of backgroundThumbnails) {
                if (file.isFile() && !knownBackgrounds.has(file.name)) {
                    result.push(path.join(this.directories.thumbnailsBg, file.name));
                }
            }
        } catch (error) {
            console.error('[Data Maid] Error collecting background thumbnails:', error);
        }

        return result;
    }

    /**
     * Collects loose persona thumbnails from the provided directories.
     * @returns {Promise<string[]>} List of paths to loose persona thumbnails
     */
    async #collectPersonaThumbnails() {
        const result = [];

        try {
            const knownPersonas = new Set();
            const personas = await fs.promises.readdir(this.directories.avatars, { withFileTypes: true });
            for (const file of personas) {
                if (file.isFile()) {
                    knownPersonas.add(file.name);
                }
            }
            const personaThumbnails = await fs.promises.readdir(this.directories.thumbnailsPersona, {
                withFileTypes: true,
            });
            for (const file of personaThumbnails) {
                if (file.isFile() && !knownPersonas.has(file.name)) {
                    result.push(path.join(this.directories.thumbnailsPersona, file.name));
                }
            }
        } catch (error) {
            console.error('[Data Maid] Error collecting persona thumbnails:', error);
        }

        return result;
    }

    /**
     * Collects chat backups from the provided directories.
     * @returns {Promise<string[]>} List of paths to chat backups
     */
    async #collectChatBackups() {
        const result = [];

        try {
            const prefix = CHAT_BACKUPS_PREFIX;
            const backups = await fs.promises.readdir(this.directories.backups, { withFileTypes: true });
            for (const file of backups) {
                if (file.isFile() && file.name.startsWith(prefix)) {
                    result.push(path.join(this.directories.backups, file.name));
                }
            }
        } catch (error) {
            console.error('[Data Maid] Error collecting chat backups:', error);
        }

        return result;
    }

    /**
     * Collects settings backups from the provided directories.
     * @returns {Promise<string[]>} List of paths to settings backups
     */
    async #collectSettingsBackups() {
        const result = [];

        try {
            const prefix = getSettingsBackupFilePrefix(this.handle);
            const backups = await fs.promises.readdir(this.directories.backups, { withFileTypes: true });
            for (const file of backups) {
                if (file.isFile() && file.name.startsWith(prefix)) {
                    result.push(path.join(this.directories.backups, file.name));
                }
            }
        } catch (error) {
            console.error('[Data Maid] Error collecting settings backups:', error);
        }

        return result;
    }

    /**
     * Parses all chat files and returns an array of chat messages.
     * Searches both individual character chats and group chats.
     * @param {function(DataMaidMessage): boolean} filterFn - Filter function to apply to each message.
     * @returns {Promise<DataMaidMessage[]>} Array of chat messages
     */
    async #parseAllChats(filterFn) {
        try {
            const allChats = [];

            const groupChats = await fs.promises.readdir(this.directories.groupChats, { withFileTypes: true });
            for (const file of groupChats) {
                if (file.isFile() && path.parse(file.name).ext === '.jsonl') {
                    const chatMessages = await this.#parseChatFile(path.join(this.directories.groupChats, file.name));
                    allChats.push(...chatMessages.filter(filterFn));
                }
            }

            const chatDirectories = await fs.promises.readdir(this.directories.chats, { withFileTypes: true });
            for (const directory of chatDirectories) {
                if (directory.isDirectory()) {
                    const chatFiles = await fs.promises.readdir(path.join(this.directories.chats, directory.name), {
                        withFileTypes: true,
                    });
                    for (const file of chatFiles) {
                        if (file.isFile() && path.parse(file.name).ext === '.jsonl') {
                            const chatMessages = await this.#parseChatFile(
                                path.join(this.directories.chats, directory.name, file.name),
                            );
                            allChats.push(...chatMessages.filter(filterFn));
                        }
                    }
                }
            }

            return allChats;
        } catch (error) {
            this.#referenceReadFailed = true;
            console.error('[Data Maid] Error parsing chats:', error);
            return [];
        }
    }

    /**
     * Parses all metadata from chat files and group definitions.
     * Extracts metadata from both active and historical chat data.
     * @param {function(DataMaidChatMetadata): boolean} filterFn - Filter function to apply to each metadata entry.
     * @returns {Promise<DataMaidChatMetadata[]>} Parsed chat metadata as an array.
     */
    async #parseAllMetadata(filterFn) {
        try {
            const allMetadata = [];

            const groups = await fs.promises.readdir(this.directories.groups, { withFileTypes: true });
            for (const file of groups) {
                if (file.isFile() && path.parse(file.name).ext === '.json') {
                    try {
                        const pathToFile = path.join(this.directories.groups, file.name);
                        const fileContent = await fs.promises.readFile(pathToFile, 'utf-8');
                        /** @type {{chat_metadata?: DataMaidChatMetadata, past_metadata?: Record<string, DataMaidChatMetadata>} | undefined} */
                        const groupData = tryParse(fileContent);
                        if (groupData?.chat_metadata && filterFn(groupData.chat_metadata)) {
                            console.warn(
                                'Found group chat metadata in group definition - this is deprecated behavior.',
                            );
                            allMetadata.push(groupData.chat_metadata);
                        }
                        if (groupData?.past_metadata) {
                            console.warn(
                                'Found group past chat metadata in group definition - this is deprecated behavior.',
                            );
                            allMetadata.push(...Object.values(groupData.past_metadata).filter(filterFn));
                        }
                    } catch (error) {
                        this.#referenceReadFailed = true;
                        console.error(`[Data Maid] Error parsing group chat file ${file.name}:`, error);
                    }
                }
            }

            const groupChats = await fs.promises.readdir(this.directories.groupChats, { withFileTypes: true });
            for (const file of groupChats) {
                if (file.isFile() && path.parse(file.name).ext === '.jsonl') {
                    const chatMessages = await this.#parseChatFile(path.join(this.directories.groupChats, file.name));
                    const chatMetadata = chatMessages?.[0]?.chat_metadata;
                    if (chatMetadata && filterFn(chatMetadata)) {
                        allMetadata.push(chatMetadata);
                    }
                }
            }

            const chatDirectories = await fs.promises.readdir(this.directories.chats, { withFileTypes: true });
            for (const directory of chatDirectories) {
                if (directory.isDirectory()) {
                    const chatFiles = await fs.promises.readdir(path.join(this.directories.chats, directory.name), {
                        withFileTypes: true,
                    });
                    for (const file of chatFiles) {
                        if (file.isFile() && path.parse(file.name).ext === '.jsonl') {
                            const chatMessages = await this.#parseChatFile(
                                path.join(this.directories.chats, directory.name, file.name),
                            );
                            const chatMetadata = chatMessages?.[0]?.chat_metadata;
                            if (chatMetadata && filterFn(chatMetadata)) {
                                allMetadata.push(chatMetadata);
                            }
                        }
                    }
                }
            }

            return allMetadata;
        } catch (error) {
            this.#referenceReadFailed = true;
            console.error('[Data Maid] Error parsing chats:', error);
            return [];
        }
    }

    /**
     * Parses a single chat file and returns an array of chat messages.
     * Each line in the JSONL file represents one message.
     * @param {string} filePath Path to the chat file to parse.
     * @returns {Promise<DataMaidMessage[]>} Parsed chat messages as an array.
     */
    async #parseChatFile(filePath) {
        try {
            const content = await fs.promises.readFile(filePath, 'utf-8');
            /** @type {(line: string) => DataMaidMessage | undefined} */
            const parseMessage = tryParse;
            return content
                .split('\n')
                .map(parseMessage)
                .filter((message) => !!message);
        } catch (error) {
            this.#referenceReadFailed = true;
            console.error(`[Data Maid] Error reading chat file ${filePath}:`, error);
            return [];
        }
    }

    /**
     * Generates a unique token for the user to clean up their data.
     * Replaces any existing token for the same user.
     * @param {string} handle - The user's handle or identifier.
     * @param {Map<string, ScannedFile>} paths - Files by the hashes in this report.
     * @returns {string} A unique token.
     */
    static generateToken(handle, paths) {
        // Remove any existing token for this user
        for (const [token, entry] of this.TOKENS.entries()) {
            if (entry.handle === handle) {
                this.TOKENS.delete(token);
            }
        }

        const token = crypto.randomBytes(32).toString('hex');
        this.TOKENS.set(token, { handle, paths });
        return token;
    }
}

/**
 * @param {string} token
 * @param {string} handle
 */
function getReportPaths(token, handle) {
    const entry = DataMaidService.TOKENS.get(token);
    return entry && entry.handle === handle ? entry.paths : undefined;
}

export const router = createRouter();

router.post('/report', async (c) => {
    try {
        const user = getUser(c);
        if (!user?.directories) {
            return sendStatus(c, 403);
        }

        const dataMaid = new DataMaidService(user.profile.handle, user.directories);
        return sendJson(c, await dataMaid.generateReport());
    } catch (error) {
        console.error('[Data Maid] Error generating data maid report:', error);
        return sendStatus(c, 500);
    }
});

router.post('/finalize', (c) => {
    try {
        const user = getUser(c);
        if (!user?.directories) {
            return sendStatus(c, 403);
        }

        const { token: value } = getBody(c);
        if (!value) {
            return sendStatus(c, 400);
        }

        const token = value.toString();
        if (!getReportPaths(token, user.profile.handle)) {
            return sendStatus(c, 403);
        }

        DataMaidService.TOKENS.delete(token);
        return sendStatus(c, 204);
    } catch (error) {
        console.error('[Data Maid] Error finalizing the token:', error);
        return sendStatus(c, 500);
    }
});

router.get('/view', async (c) => {
    try {
        const user = getUser(c);
        if (!user?.directories) {
            return sendStatus(c, 403);
        }

        const query = getQuery(c);
        if (!query.token || !query.hash) {
            return sendStatus(c, 400);
        }

        const token = query.token.toString();
        const hash = query.hash.toString();

        const paths = getReportPaths(token, user.profile.handle);
        if (!paths) {
            return sendStatus(c, 403);
        }

        const fileEntry = paths.get(hash);
        if (!fileEntry) {
            return sendStatus(c, 404);
        }

        if (!isPathUnderParent(user.directories.root, fileEntry.path)) {
            console.warn('[Data Maid] Attempted access to a file outside of the user directory:', fileEntry.path);
            return sendStatus(c, 403);
        }

        const pathToFile = fileEntry.path;
        if (!fs.existsSync(pathToFile)) {
            return sendStatus(c, 404);
        }

        const fileBuffer = await fs.promises.readFile(pathToFile);
        const mimeType = mime.lookup(pathToFile) || 'text/plain';
        return c.body(fileBuffer, 200, { 'Content-Type': mimeType });
    } catch (error) {
        console.error('[Data Maid] Error viewing file:', error);
        return sendStatus(c, 500);
    }
});

router.post('/delete', async (c) => {
    try {
        const user = getUser(c);
        if (!user?.directories) {
            return sendStatus(c, 403);
        }

        const { token, hashes } = getBody(c);
        if (!token || !Array.isArray(hashes) || hashes.length === 0) {
            return sendStatus(c, 400);
        }

        const paths = getReportPaths(token, user.profile.handle);
        if (!paths) {
            return sendStatus(c, 403);
        }

        const selected = Array.from(new Set(hashes), (hash) => paths.get(hash)).filter((file) => file !== undefined);
        const dataMaid = new DataMaidService(user.profile.handle, user.directories);
        if (!(await dataMaid.stillLoose(selected))) {
            return sendStatus(c, 409);
        }
        // While checking references, another scan or closing the dialog can retire this token.
        if (!getReportPaths(token, user.profile.handle)) {
            return sendStatus(c, 403);
        }

        // Keep the last check and the unlinks in one turn so another request cannot
        // edit or attach a later file while the first one is being deleted.
        for (const file of selected) {
            const stat = fs.lstatSync(file.path, { throwIfNoEntry: false });
            if (!stat?.isFile() || stat.size !== file.size || stat.mtimeMs !== file.mtime) {
                return sendStatus(c, 409);
            }
        }
        for (const file of selected) {
            fs.unlinkSync(file.path);
        }

        return sendStatus(c, 204);
    } catch (error) {
        console.error('[Data Maid] Error deleting files:', error);
        return sendStatus(c, 500);
    }
});
