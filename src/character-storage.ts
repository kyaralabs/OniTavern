import path from 'node:path';
import fs from 'node:fs';
import { Buffer } from 'node:buffer';

import storage from 'node-persist';
import { sync as writeFileAtomicSync } from 'write-file-atomic';

import { DEFAULT_AVATAR_PATH } from './constants.ts';
import { parse, retargetCardLore, write, writeIfServerEncoded } from './character-card-parser.ts';
import { toCardPicture } from './images.ts';
import type { Visitor } from './routing.ts';
import { getUserDirectoriesList, type UserDirectoryList } from './users.ts';
import { getConfigValue, MemoryLimitedMap } from './util.ts';

// With 100 MB limit it would take roughly 3000 characters to reach this limit
const memoryCacheCapacity = getConfigValue('performance.memoryCacheCapacity', '100mb');
const memoryCache = new MemoryLimitedMap(memoryCacheCapacity);
// Some Android devices require tighter memory management
const isAndroid = process.platform === 'android';
const useDiskCache = getConfigValue('performance.useDiskCache', true, 'boolean');

class DiskCache {
    static readonly SYNC_INTERVAL = 5 * 60 * 1000;

    #instance?: storage.LocalStorage;
    #syncInterval?: NodeJS.Timeout;

    #needsPruning = false;

    schedulePruning() {
        if (useDiskCache) this.#needsPruning = true;
    }

    get cachePath() {
        return path.join(globalThis.DATA_ROOT, '_cache', 'characters');
    }

    async #syncCacheEntries() {
        try {
            if (!this.#needsPruning) return;
            this.#needsPruning = false;
            // All users share one cache. A change to one user's card must not evict other users' entries.
            await this.verify(await getUserDirectoriesList());
        } catch (error) {
            console.error('Error while synchronizing cache entries:', error);
        }
    }

    async instance() {
        if (this.#instance) {
            return this.#instance;
        }

        // node-persist supports a file descriptor limit that is missing from its declarations.
        const options: storage.InitOptions & { maxFileDescriptors: number } = {
            dir: this.cachePath,
            ttl: false,
            forgiveParseErrors: true,
            expiredInterval: 0,
            maxFileDescriptors: 100,
        };
        this.#instance = storage.create(options);
        await this.#instance.init();
        this.#syncInterval = setInterval(this.#syncCacheEntries.bind(this), DiskCache.SYNC_INTERVAL);
        return this.#instance;
    }

    /** Prune disk cache entries whose keys no longer match a character file. */
    async verify(directoriesList: UserDirectoryList[]) {
        try {
            if (!useDiskCache) {
                return;
            }

            const cache = await this.instance();
            const characterDirs = new Set(directoriesList.map((dir) => dir.characters));
            const currentFiles = new Set<string>();
            for (const dir of characterDirs) {
                for (const name of fs.readdirSync(dir)) {
                    if (path.extname(name).toLowerCase() !== '.png') continue;
                    const file = path.join(dir, name);
                    const stat = fs.statSync(file, { throwIfNoEntry: false });
                    if (stat?.isFile()) currentFiles.add(cache.getDatumPath(getCacheKey(file, stat)));
                }
            }
            // removeItem expects the original key, not the digest that node-persist uses as the filename.
            for (const file of fs.readdirSync(this.cachePath, { withFileTypes: true })) {
                if (!file.isFile() || !/^[a-f0-9]{64}$/.test(file.name)) continue;
                const filename = path.join(this.cachePath, file.name);
                if (currentFiles.has(filename)) continue;
                const record = await cache.readFile(filename);
                if (typeof record === 'string' || typeof record.key !== 'string') continue;
                const { key } = record;
                if (!characterDirs.has(path.dirname(key)) || !/\.png--?\d+(?:\.\d+)?$/i.test(key)) continue;
                if (cache.getDatumPath(key) === filename) await cache.removeItem(key);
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

function getCacheKey(inputFile: string, stat = fs.statSync(inputFile, { throwIfNoEntry: false })) {
    return stat ? `${inputFile}-${stat.mtimeMs}` : inputFile;
}

/** Read card metadata from the memory cache, disk cache or PNG, in that order. */
export async function readCharacterData(inputFile: string, stat?: fs.Stats): Promise<string> {
    const cacheKey = getCacheKey(inputFile, stat);
    const inMemory = memoryCache.get(cacheKey);
    if (inMemory !== undefined) return inMemory;
    if (useDiskCache) {
        try {
            const cache = await diskCache.instance();
            const cachedData: string | undefined = await cache.getItem(cacheKey);
            if (cachedData) {
                if (!isAndroid) memoryCache.set(cacheKey, cachedData);
                return cachedData;
            }
        } catch (error) {
            console.warn('Error while reading from disk cache:', error);
        }
    }

    const result = await parse(inputFile);
    if (!isAndroid) memoryCache.set(cacheKey, result);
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
 * @param inputFile Path to the image or an image buffer from an archive
 * @param outputFile Target image filename, including the PNG extension
 * @param options Crop a new picture or reuse the stored card image.
 */
export async function writeCharacterData(
    inputFile: string | Buffer,
    data: string,
    outputFile: string,
    user: Visitor,
    { crop, stored = false }: { crop?: unknown; stored?: boolean } = {},
) {
    if (typeof inputFile === 'string') {
        for (const key of memoryCache.keys()) {
            if (key.startsWith(inputFile)) {
                memoryCache.delete(key);
                break;
            }
        }
    }

    /** Reads the new picture and makes the picture of the card from it. */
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

    /** Puts the card in the new picture. */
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
    // Keep the exact name on edits. Edit requests can also supply a name without the PNG suffix.
    const filename = outputFile.toLowerCase().endsWith('.png') ? outputFile : `${outputFile}.png`;
    const outputImagePath = path.join(user.directories.characters, filename);

    saveImage(outputImagePath, outputImage);
}

function saveImage(file: string, image: Buffer) {
    writeFileAtomicSync(file, image);
    diskCache.schedulePruning();
}

// A cached card only describes the preferred metadata chunk. The V2 fallback
// can have a different link. Scan and update both during the synchronous rename.
export function retargetCharacterLore(directory: string, previous: string, next: string) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        if (!entry.isFile() || path.extname(entry.name).toLowerCase() !== '.png') continue;
        const file = path.join(directory, entry.name);
        const updated = retargetCardLore(fs.readFileSync(file), previous, next);
        if (!updated) continue;
        memoryCache.delete(getCacheKey(file));
        saveImage(file, updated);
    }
}

/**
 * Puts the card in the stored image of a character.
 *
 * A picture in the form in which the server encodes one is not encoded again: it would give the same picture.
 * Any other file is encoded as a new picture is, and kept as it is when it is animated or when the image library
 * refuses it.
 */
async function writeStoredImage(imagePath: string, data: string) {
    let storedImage;
    try {
        storedImage = await fs.promises.readFile(imagePath);
    } catch (error) {
        // An image that is there but cannot be read fails the save: the fallback image must not replace it.
        if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'ENOENT') {
            throw error;
        }
        console.warn(`No image: ${imagePath}.`, 'Using a fallback image.');
        return write(await fs.promises.readFile(DEFAULT_AVATAR_PATH), data);
    }

    const outputImage = writeIfServerEncoded(storedImage, data);
    if (outputImage) {
        return outputImage;
    }

    let image: Buffer = storedImage;
    try {
        image = await toCardPicture(storedImage);
    } catch (error) {
        // A file that the image library refuses is kept as it is.
        console.error(`Failed to read image: ${imagePath}`, error);
    }

    return write(image, data);
}
