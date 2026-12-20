import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import mime from 'mime-types';
import { createRouter, getQuery, getUser, sendJson, sendStatus } from '../routing.ts';
import { getBody } from '../request-body.ts';
import { getSettingsBackupFilePrefix } from '../settings-snapshots.ts';
import { CHAT_BACKUPS_PREFIX } from './chats.ts';
import { groupChatFileStem, type GroupFile } from './groups.ts';
import { thumbnailFolders, type ThumbnailType } from './thumbnails.ts';
import type { UserDirectoryList } from '../users.ts';
import { isPathUnderParent, tryParse } from '../util.ts';
import { SETTINGS_FILE } from '../constants.ts';

const sha256 = (str: string) => crypto.createHash('sha256').update(str).digest('hex');

/** The entry excluding the sensitive paths. */
export type DataMaidSanitizedRecord = {
    /** The name of the file. */
    name: string;
    /** The SHA-256 hash of the file path. */
    hash: string;
    /** The name of the parent directory, if applicable. */
    parent?: string;
    /** The size of the file in bytes, if available. */
    size?: number;
    /** The last modification time of the file, if available. */
    mtime?: number;
};

type Category =
    | 'images'
    | 'files'
    | 'chats'
    | 'groupChats'
    | 'avatarThumbnails'
    | 'backgroundThumbnails'
    | 'personaThumbnails'
    | 'chatBackups'
    | 'settingsBackups';

/** The report containing loose user data. */
export type DataMaidSanitizedReport = Record<Category, DataMaidSanitizedRecord[]>;

type FileLink = { url: string };
type ChatMetadata = { attachments?: FileLink[]; chat_backgrounds?: string[] };
type ChatMessage = {
    chat_metadata?: ChatMetadata;
    extra?: {
        // Old messages use image, video and image_swipes instead of media, and file instead of files.
        image?: string;
        video?: string;
        image_swipes?: string[];
        media?: FileLink[];
        file?: FileLink;
        files?: FileLink[];
    };
};

type AttachmentSettings = {
    extension_settings?: { attachments?: FileLink[]; character_attachments?: Record<string, FileLink[]> };
};

type ScannedFile = { path: string; category: Category; size?: number; mtime?: number };
type DataMaidTokenEntry = { handle: string; paths: Map<string, ScannedFile> };

/**
 * Service for detecting and managing loose user data files.
 * Helps identify orphaned files that are no longer referenced by the application.
 */
class DataMaidService {
    private readonly handle: string;
    private readonly directories: UserDirectoryList;

    /** Map clean-up tokens to user IDs */
    static readonly TOKENS = new Map<string, DataMaidTokenEntry>();

    /**
     * Creates a new DataMaidService instance for a specific user.
     * @param directories List of user directories to scan for loose data.
     */
    constructor(handle: string, directories: UserDirectoryList) {
        this.handle = handle;
        this.directories = directories;
    }

    // The report can show partial results after a read error. Deletion needs a complete reference check.
    #referenceReadFailed = false;

    readonly #collect: Record<Category, () => Promise<string[]>> = {
        images: () => this.#collectImages(),
        files: () => this.#collectFiles(),
        chats: () => this.#collectChats(),
        groupChats: () => this.#collectGroupChats(),
        avatarThumbnails: () => this.#collectThumbnails('avatar'),
        backgroundThumbnails: () => this.#collectThumbnails('bg'),
        personaThumbnails: () => this.#collectThumbnails('persona'),
        chatBackups: () => this.#collectBackups('chat'),
        settingsBackups: () => this.#collectBackups('settings'),
    };

    /** Keep the paths private and remember the same size and time the user sees. */
    async generateReport() {
        const report = {} as DataMaidSanitizedReport;
        const paths = new Map<string, ScannedFile>();
        for (const category of Object.keys(this.#collect) as Category[]) {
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
     */
    async stillLoose(files: ScannedFile[]) {
        const loose = new Set<string>();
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
     */
    async #collectImages(): Promise<string[]> {
        const result: string[] = [];

        try {
            const messages = await this.#parseAllChats(
                (x) =>
                    !!x?.extra?.image ||
                    !!x?.extra?.video ||
                    Array.isArray(x?.extra?.image_swipes) ||
                    Array.isArray(x?.extra?.media),
            );
            const knownImages = new Set<string>();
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
            const knownImageFullPaths = new Set<string>();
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
     */
    async #collectFiles(): Promise<string[]> {
        const result: string[] = [];

        try {
            const messages = await this.#parseAllChats(
                (x) => !!x?.extra?.file?.url || (Array.isArray(x?.extra?.files) && x.extra.files.length > 0),
            );
            const knownFiles = new Set<string>();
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
                const settings = tryParse<AttachmentSettings>(settingsContent);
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
                if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
                    this.#referenceReadFailed = true;
                    console.error('[Data Maid] Error reading settings file:', error);
                }
            }
            const knownFileFullPaths = new Set<string>();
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
     */
    async #collectChats(): Promise<string[]> {
        const result: string[] = [];

        try {
            const knownChatFolders = new Set<string>();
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
     */
    async #collectGroupChats(): Promise<string[]> {
        const result: string[] = [];

        try {
            const groups = await fs.promises.readdir(this.directories.groups, { withFileTypes: true });
            const knownGroupChats = new Set<string>();
            for (const file of groups) {
                if (file.isFile() && path.parse(file.name).ext === '.json') {
                    try {
                        const pathToFile = path.join(this.directories.groups, file.name);
                        const fileContent = await fs.promises.readFile(pathToFile, 'utf-8');
                        const groupData = tryParse<GroupFile>(fileContent);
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

    /** A cached thumbnail is loose when the original file no longer exists. */
    async #collectThumbnails(type: ThumbnailType) {
        const result: string[] = [];
        try {
            const { original, cache } = thumbnailFolders(this.directories, type);
            const originals = await fs.promises.readdir(original, { withFileTypes: true });
            const known = new Set(originals.filter((file) => file.isFile()).map((file) => file.name));
            const thumbnails = await fs.promises.readdir(cache, { withFileTypes: true });
            for (const file of thumbnails) {
                if (file.isFile() && !known.has(file.name)) {
                    result.push(path.join(cache, file.name));
                }
            }
        } catch (error) {
            const kind = type === 'bg' ? 'background' : type;
            console.error(`[Data Maid] Error collecting ${kind} thumbnails:`, error);
        }
        return result;
    }

    async #collectBackups(kind: 'chat' | 'settings') {
        const result: string[] = [];
        try {
            const prefix = kind === 'chat' ? CHAT_BACKUPS_PREFIX : getSettingsBackupFilePrefix(this.handle);
            const backups = await fs.promises.readdir(this.directories.backups, { withFileTypes: true });
            for (const file of backups) {
                if (file.isFile() && file.name.startsWith(prefix)) {
                    result.push(path.join(this.directories.backups, file.name));
                }
            }
        } catch (error) {
            console.error(`[Data Maid] Error collecting ${kind} backups:`, error);
        }
        return result;
    }

    /** Visit group chats first, then each character's chats. Let callers handle incomplete scans. */
    async #forEachChat(visit: (messages: ChatMessage[]) => void) {
        const scanDirectory = async (directory: string) => {
            const files = await fs.promises.readdir(directory, { withFileTypes: true });
            for (const file of files) {
                if (file.isFile() && path.parse(file.name).ext === '.jsonl') {
                    visit(await this.#parseChatFile(path.join(directory, file.name)));
                }
            }
        };

        await scanDirectory(this.directories.groupChats);
        const directories = await fs.promises.readdir(this.directories.chats, { withFileTypes: true });
        for (const directory of directories) {
            if (directory.isDirectory()) await scanDirectory(path.join(this.directories.chats, directory.name));
        }
    }

    /**
     * Parses all chat files and returns an array of chat messages.
     * Searches both individual character chats and group chats.
     */
    async #parseAllChats(filterFn: (message: ChatMessage) => boolean): Promise<ChatMessage[]> {
        try {
            const allChats: ChatMessage[] = [];

            await this.#forEachChat((messages) => {
                allChats.push(...messages.filter(filterFn));
            });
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
     * @param filterFn Filter function to apply to each metadata entry.
     */
    async #parseAllMetadata(filterFn: (metadata: ChatMetadata) => boolean): Promise<ChatMetadata[]> {
        try {
            const allMetadata: ChatMetadata[] = [];

            const groups = await fs.promises.readdir(this.directories.groups, { withFileTypes: true });
            for (const file of groups) {
                if (file.isFile() && path.parse(file.name).ext === '.json') {
                    try {
                        const pathToFile = path.join(this.directories.groups, file.name);
                        const fileContent = await fs.promises.readFile(pathToFile, 'utf-8');

                        const groupData = tryParse<{
                            chat_metadata?: ChatMetadata;
                            past_metadata?: Record<string, ChatMetadata>;
                        }>(fileContent);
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

            await this.#forEachChat((messages) => {
                const metadata = messages[0]?.chat_metadata;
                if (metadata && filterFn(metadata)) allMetadata.push(metadata);
            });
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
     */
    async #parseChatFile(filePath: string): Promise<ChatMessage[]> {
        try {
            const content = await fs.promises.readFile(filePath, 'utf-8');
            return content
                .split('\n')
                .map(tryParse<ChatMessage>)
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
     */
    static generateToken(handle: string, paths: Map<string, ScannedFile>): string {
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

function getReportPaths(token: string, handle: string) {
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

        const { token: value } = getBody<'POST /api/data-maid/finalize'>(c);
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

        const { token, hashes } = getBody<'POST /api/data-maid/delete'>(c);
        if (!token || hashes.length === 0) {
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
