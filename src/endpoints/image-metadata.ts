/**
 * Generic image metadata service.
 * Provides on-demand metadata generation with file mtime-based caching.
 */

import * as fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { imageSize } from 'image-size';
import writeFileAtomic from 'write-file-atomic';

import { describePicture, isAnimated as isAnimatedPicture } from '../images.ts';
import { type Context, createRouter, getUser, sendJson } from '../routing.ts';
import { getBody } from '../request-body.ts';
import { createTurns, getConfigValue, isPathUnderParent } from '../util.ts';

const METADATA_FILE = 'image-metadata.json';

export type ImageMetadata = {
    /** SHA-256 hash of the image file. */
    hash?: string;
    /** Aspect ratio (width / height) of the image. */
    aspectRatio?: number;
    /** Whether the image is animated. */
    isAnimated?: boolean;
    /** Dominant color in hex format (e.g., '#RRGGBB'). */
    dominantColor?: string;
    /** Array of virtual folder IDs the image belongs to. */
    folderIds: string[];
    /** Timestamp when the image was added. */
    addedTimestamp?: number;
    /** Thumbnail resolution (width * height) for cache invalidation. */
    thumbnailResolution?: number;
    /** File modification time for cache invalidation (internal use). */
    mtime?: number;
};

type Folder = { id: string; name: string; thumbnailFile: string | null };

type MetadataIndex = {
    /** Metadata version. */
    version: number;
    /** Mapping of relative paths to their metadata. */
    images: Record<string, ImageMetadata>;
    /** Virtual folders. */
    folders: Folder[];
};

export const thumbnailDimensions = {
    bg: getConfigValue('thumbnails.dimensions.bg', [160, 90]),
    avatar: getConfigValue('thumbnails.dimensions.avatar', [96, 144]),
    persona: getConfigValue('thumbnails.dimensions.persona', [96, 144]),
};

export function isThumbnailType(value: unknown): value is keyof typeof thumbnailDimensions {
    return typeof value === 'string' && Object.hasOwn(thumbnailDimensions, value);
}

/** Gets the configured resolution for a given thumbnail type. */
function getThumbnailResolution(type?: string): number {
    if (!isThumbnailType(type)) return 0;
    const dims = thumbnailDimensions[type];
    if (Array.isArray(dims) && dims.length >= 2) {
        return Number(dims[0]) * Number(dims[1]);
    }
    return 0;
}

/**
 * Generates metadata for a single image file.
 * @param type The thumbnail type for resolution calculation.
 * @returns A metadata object. Throws an error if processing fails.
 */
async function generateImageMetadata(filePath: string, type?: string): Promise<ImageMetadata> {
    const buffer = await fs.readFile(filePath);
    const hash = crypto.createHash('sha256').update(buffer).digest('hex');
    const dimensions = imageSize(buffer);

    if (!dimensions || !dimensions.width || !dimensions.height) {
        throw new Error('Could not determine image dimensions.');
    }

    const isAnimated = dimensions.type === 'gif' || isAnimatedPicture(buffer);

    // Grey stands in for an animation, and for a picture that cannot be read. A picture that is read has the shape
    // that it has once turned, like its thumbnail.
    let dominantColor = '#808080';
    let { width, height } = dimensions;
    if (!isAnimated) {
        try {
            ({ width, height, averageColor: dominantColor } = await describePicture(buffer));
        } catch (error) {
            console.warn(
                '[ImageMetadata] Failed to calculate average color:',
                error instanceof Error ? error.message : error,
            );
        }
    }

    const aspectRatio = width / height;

    let addedTimestamp;
    try {
        const stats = await fs.stat(filePath);
        addedTimestamp = Math.floor(stats.birthtimeMs || stats.mtimeMs);
    } catch {
        addedTimestamp = Date.now();
    }

    return {
        hash,
        aspectRatio: parseFloat(aspectRatio.toFixed(4)),
        isAnimated,
        dominantColor,
        folderIds: [],
        addedTimestamp,
        thumbnailResolution: getThumbnailResolution(type),
    };
}

/**
 * Reads the centralized metadata index from the user data root.
 * @returns The metadata index. It is empty when there is no file yet, and when the file
 * does not hold JSON. Any other failure to read it throws: an index that is taken for empty is written back empty.
 */
export async function readMetadataIndex(userDataRoot: string): Promise<MetadataIndex> {
    const indexPath = path.join(userDataRoot, METADATA_FILE);
    try {
        return JSON.parse(await fs.readFile(indexPath, 'utf8'));
    } catch (error) {
        if (
            !(error instanceof SyntaxError) &&
            !(error instanceof Error && 'code' in error && error.code === 'ENOENT')
        ) {
            throw error;
        }
        return { version: 1, images: {}, folders: [] };
    }
}

/** Writes the centralized metadata index to the user data root. */
async function writeMetadataIndex(userDataRoot: string, metadata: MetadataIndex) {
    const indexPath = path.join(userDataRoot, METADATA_FILE);
    const jsonString = JSON.stringify(metadata, null, 4);
    await writeFileAtomic(indexPath, jsonString, 'utf8');
}

/** How many times a request reads a picture that keeps being replaced while it is read. */
const MAX_READINGS = 3;

/** Runs the changes of an index one at a time. Its key is the user data root of the index. */
const inTurn = createTurns();

/**
 * Reads the index, lets a function change it, and writes it if it changed. The changes of an index happen one at a
 * time, in the order in which they were asked for. Reading a picture does not hold the server, so a request could
 * otherwise write an index that it read before another request changed it, and undo that change.
 * @param change Changes the index. Nothing is written if it throws.
 */
function changeIndex<T>(userDataRoot: string, change: (index: MetadataIndex) => T | Promise<T>): Promise<T> {
    return inTurn(userDataRoot, async () => {
        const index = await readMetadataIndex(userDataRoot);
        const before = JSON.stringify(index);
        const result = await change(index);
        if (JSON.stringify(index) !== before) {
            await writeMetadataIndex(userDataRoot, index);
        }
        return result;
    });
}

/**
 * Gets metadata for multiple images, generating on-demand as needed.
 * Uses relative paths from the user data root as keys in the centralized index.
 * @param type The thumbnail type for resolution calculation.
 */
export async function getOrGenerateMetadataBatch(
    userDataRoot: string,
    relativePaths: string[],
    type?: string,
): Promise<{ results: Record<string, ImageMetadata> }> {
    /** @returns Its key in the index, with forward slashes */
    const toKey = (relativePath: string): string => relativePath.replaceAll(path.sep, path.posix.sep);
    /** @returns When it last changed */
    const readMtime = (relativePath: string): Promise<number | undefined> =>
        fs.stat(path.join(userDataRoot, relativePath)).then(
            (stats) => stats.mtimeMs,
            () => undefined,
        );

    // A picture that is asked for twice is read once.
    const paths = [...new Set(relativePaths)];
    /** What was read of each picture, with the time of its file then */
    const generated: Map<string, ImageMetadata> = new Map();
    /** How many times each picture was read, readable or not, and the time of its file the last time. */
    const readings: Map<string, { mtime: number | undefined; times: number }> = new Map();

    for (;;) {
        // The whole answer is what the index holds in one turn, so that it agrees with itself.
        const { results, unread } = await changeIndex(userDataRoot, async (index) => {
            const results: Record<string, ImageMetadata> = {};

            const unread: string[] = [];
            // The files are looked at together: the other changes of the index wait for this turn.
            const mtimes = await Promise.all(paths.map(readMtime));
            paths.forEach((relativePath, position) => {
                const key = toKey(relativePath);
                const mtime = mtimes[position];
                if (mtime === undefined) {
                    return;
                }

                // What was read is stored if the picture is still the one that was read. It can have been replaced,
                // renamed or removed meanwhile, and its folders can have changed.
                const metadata = generated.get(relativePath);
                if (metadata?.mtime === mtime) {
                    metadata.folderIds = index.images[key]?.folderIds ?? metadata.folderIds;
                    index.images[key] = metadata;
                    generated.delete(relativePath);
                }

                // The answer is what the index holds for the picture as it is now. A picture that the index does
                // not describe as it is now is read, unless it was already and could not be, or it keeps being
                // replaced while it is read: then it is left out of the answer.
                const reading = readings.get(relativePath);
                if (index.images[key]?.mtime === mtime) {
                    results[relativePath] = index.images[key];
                } else if (reading?.mtime !== mtime && (reading?.times ?? 0) < MAX_READINGS) {
                    unread.push(relativePath);
                }
            });

            return { results, unread };
        });

        if (unread.length === 0) {
            return { results };
        }

        // The pictures are read outside the turn with the index: reading them takes long.
        for (const relativePath of unread) {
            const mtime = await readMtime(relativePath);
            readings.set(relativePath, { mtime, times: (readings.get(relativePath)?.times ?? 0) + 1 });
            if (mtime === undefined) {
                continue;
            }

            try {
                const metadata = await generateImageMetadata(path.join(userDataRoot, relativePath), type);
                metadata.mtime = mtime;
                generated.set(relativePath, metadata);
            } catch (error) {
                console.warn(
                    `[ImageMetadata] Failed to generate metadata for ${relativePath}:`,
                    error instanceof Error ? error.message : error,
                );
            }
        }
    }
}

/** Removes metadata for an image from the centralized index. */
export async function removeMetadata(userDataRoot: string, relativePath: string) {
    const posixPath = relativePath.replaceAll(path.sep, path.posix.sep);
    await changeIndex(userDataRoot, (index) => {
        if (!index.images[posixPath]) {
            return;
        }

        delete index.images[posixPath];

        // Clear any folder thumbnailFile references that point to the deleted file
        const deletedFileName = path.posix.basename(posixPath);
        if (Array.isArray(index.folders)) {
            for (const folder of index.folders) {
                if (folder.thumbnailFile === deletedFileName) {
                    folder.thumbnailFile = '';
                }
            }
        }
    });
}

/** Updates metadata for an image (e.g., after rename). */
export function renameMetadata(
    userDataRoot: string,
    oldRelativePath: string,
    newRelativePath: string,
): Promise<ImageMetadata> {
    const posixOldPath = oldRelativePath.replaceAll(path.sep, path.posix.sep);
    const posixNewPath = newRelativePath.replaceAll(path.sep, path.posix.sep);
    return changeIndex(userDataRoot, (index) => {
        const data = index.images[posixOldPath];

        if (!data) {
            throw new Error(`Image '${oldRelativePath}' not found in metadata.`);
        }

        delete index.images[posixOldPath];
        index.images[posixNewPath] = data;

        // Update any folder thumbnailFile references that point to the old filename
        const oldFileName = path.posix.basename(posixOldPath);
        const newFileName = path.posix.basename(posixNewPath);
        if (oldFileName !== newFileName && Array.isArray(index.folders)) {
            for (const folder of index.folders) {
                if (folder.thumbnailFile === oldFileName) {
                    folder.thumbnailFile = newFileName;
                }
            }
        }

        return data;
    });
}

/** Creates a new virtual folder. */
function createFolder(userDataRoot: string, name: string): Promise<Folder> {
    return changeIndex(userDataRoot, (index) => {
        const folder = { id: crypto.randomUUID(), name, thumbnailFile: '' };
        index.folders.push(folder);
        return folder;
    });
}

/**
 * Sets thumbnail files for multiple folders in a single atomic read-modify-write.
 * Folders not found in the index are silently skipped.
 */
function setFolderThumbnailsBatch(
    userDataRoot: string,
    updates: { id: string; thumbnailFile: string }[],
): Promise<void> {
    return changeIndex(userDataRoot, (index) => {
        for (const { id, thumbnailFile } of updates) {
            const folder = index.folders.find((f) => f.id === id);
            if (folder) {
                folder.thumbnailFile = thumbnailFile;
            }
        }
    });
}

/** Renames or updates a virtual folder. */
function updateFolder(
    userDataRoot: string,
    folderId: string,
    updates: Partial<Pick<Folder, 'name' | 'thumbnailFile'>>,
): Promise<Folder> {
    return changeIndex(userDataRoot, (index) => {
        const folder = index.folders.find((f) => f.id === folderId);
        if (!folder) throw new Error(`Folder '${folderId}' not found.`);
        if (updates.name !== undefined) folder.name = updates.name;
        if (updates.thumbnailFile !== undefined) folder.thumbnailFile = updates.thumbnailFile;
        return folder;
    });
}

/** Deletes a virtual folder and removes its ID from all images. */
function deleteFolder(userDataRoot: string, folderId: string): Promise<void> {
    return changeIndex(userDataRoot, (index) => {
        const idx = index.folders.findIndex((f) => f.id === folderId);
        if (idx === -1) throw new Error(`Folder '${folderId}' not found.`);
        index.folders.splice(idx, 1);
        // Remove folderId from all images
        for (const meta of Object.values(index.images)) {
            if (Array.isArray(meta.folderIds)) {
                const fi = meta.folderIds.indexOf(folderId);
                if (fi !== -1) meta.folderIds.splice(fi, 1);
            }
        }
    });
}

/** Assigns images to a folder. */
function assignImagesToFolder(userDataRoot: string, folderId: string, relativePaths: string[]): Promise<void> {
    return changeIndex(userDataRoot, async (index) => {
        if (!index.folders.some((f) => f.id === folderId)) {
            throw new Error(`Folder '${folderId}' not found.`);
        }
        for (const rp of relativePaths) {
            const posixPath = rp.replaceAll(path.sep, path.posix.sep);

            // Validate: must be a backgrounds/ path, and no path-traversal segments
            const normalized = path.posix.normalize(posixPath);
            if (!normalized.startsWith('backgrounds/') || normalized.split('/').some((seg) => seg === '..')) {
                throw new Error(`Invalid background path: '${posixPath}'`);
            }

            // Validate: skip silently on missing files
            const absPath = path.join(userDataRoot, normalized);
            try {
                await fs.access(absPath);
            } catch {
                console.warn(`[ImageMetadata] Skipping missing background file: '${posixPath}'`);
                continue;
            }

            let meta = index.images[normalized];
            if (!meta) {
                // Create a stub entry so folderIds can be stored even before full metadata generation
                meta = { folderIds: [] };
                index.images[normalized] = meta;
            }
            if (!Array.isArray(meta.folderIds)) meta.folderIds = [];
            if (!meta.folderIds.includes(folderId)) {
                meta.folderIds.push(folderId);
            }
        }
    });
}

/** Unassigns images from a folder. */
function unassignImagesFromFolder(userDataRoot: string, folderId: string, relativePaths: string[]): Promise<void> {
    return changeIndex(userDataRoot, (index) => {
        for (const rp of relativePaths) {
            const posixPath = rp.replaceAll(path.sep, path.posix.sep);
            const meta = index.images[posixPath];
            if (!meta || !Array.isArray(meta.folderIds)) continue;
            const fi = meta.folderIds.indexOf(folderId);
            if (fi !== -1) meta.folderIds.splice(fi, 1);
        }
    });
}

export const router = createRouter();

function internalError(c: Context, message: string, error: unknown) {
    console.error(`[ImageMetadata] ${message}:`, error);
    return sendJson(c, { error: 'Internal server error.' }, 500);
}

/** Create a new folder. */
router.post('/folders/create', async (c) => {
    try {
        const { name } = getBody<'POST /api/image-metadata/folders/create'>(c);
        if (!name) {
            return sendJson(c, { error: '"name" is required.' }, 400);
        }
        const folder = await createFolder(getUser(c).directories.root, name.trim());
        return sendJson(c, folder);
    } catch (error) {
        return internalError(c, 'Folder create error', error);
    }
});

/** Batch-set thumbnail files for multiple folders in one write. */
router.post('/folders/set-thumbnails', async (c) => {
    try {
        const { updates } = getBody<'POST /api/image-metadata/folders/set-thumbnails'>(c);
        if (updates.some((u) => !u.id)) {
            return sendJson(c, { error: '"updates" must be an array of {id, thumbnailFile}.' }, 400);
        }
        await setFolderThumbnailsBatch(getUser(c).directories.root, updates);
        return sendJson(c, { ok: true });
    } catch (error) {
        return internalError(c, 'Folder set-thumbnails error', error);
    }
});

/** Update a folder. */
router.post('/folders/update', async (c) => {
    try {
        const { id, ...updates } = getBody<'POST /api/image-metadata/folders/update'>(c);
        if (!id) {
            return sendJson(c, { error: '"id" is required.' }, 400);
        }
        const folder = await updateFolder(getUser(c).directories.root, id, updates);
        return sendJson(c, folder);
    } catch (error) {
        if (error instanceof Error && error.message.includes('not found')) {
            return sendJson(c, { error: error.message }, 404);
        }
        return internalError(c, 'Folder update error', error);
    }
});

/** Delete a folder and unassign all images. */
router.post('/folders/delete', async (c) => {
    try {
        const { id } = getBody<'POST /api/image-metadata/folders/delete'>(c);
        if (!id) {
            return sendJson(c, { error: '"id" is required.' }, 400);
        }
        await deleteFolder(getUser(c).directories.root, id);
        return sendJson(c, { ok: true });
    } catch (error) {
        if (error instanceof Error && error.message.includes('not found')) {
            return sendJson(c, { error: error.message }, 404);
        }
        return internalError(c, 'Folder delete error', error);
    }
});

/** Assign images to a folder. */
router.post('/folders/assign', async (c) => {
    try {
        const { id, paths } = getBody<'POST /api/image-metadata/folders/assign'>(c);
        if (!id) {
            return sendJson(c, { error: '"id" is required.' }, 400);
        }
        await assignImagesToFolder(getUser(c).directories.root, id, paths);
        return sendJson(c, { ok: true });
    } catch (error) {
        if (error instanceof Error && error.message.includes('not found')) {
            return sendJson(c, { error: error.message }, 404);
        }
        return internalError(c, 'Folder assign error', error);
    }
});

/** Unassign images from a folder. */
router.post('/folders/unassign', async (c) => {
    try {
        const { id, paths } = getBody<'POST /api/image-metadata/folders/unassign'>(c);
        if (!id) {
            return sendJson(c, { error: '"id" is required.' }, 400);
        }
        await unassignImagesFromFolder(getUser(c).directories.root, id, paths);
        return sendJson(c, { ok: true });
    } catch (error) {
        return internalError(c, 'Folder unassign error', error);
    }
});

/** Get metadata for image(s) by path. */
router.post('/', async (c) => {
    try {
        const { path: singlePath, paths, type } = getBody<'POST /api/image-metadata'>(c);

        if (!singlePath && !paths) {
            return sendJson(c, { error: 'Either "path" or "paths" is required.' }, 400);
        }

        const userDataRoot = getUser(c).directories.root;

        // Helper to validate a path is under user data directory
        const validatePath = (relativePath: string) => {
            const fullPath = path.resolve(userDataRoot, relativePath);
            if (!isPathUnderParent(userDataRoot, fullPath)) {
                throw new Error(`Path "${relativePath}" is outside the user data directory.`);
            }
            return relativePath;
        };

        // Handle single path
        if (singlePath && !paths) {
            const relativePath = validatePath(singlePath);
            const fullPath = path.join(userDataRoot, relativePath);

            try {
                await fs.access(fullPath);
            } catch {
                return sendJson(c, { error: 'File not found.' }, 404);
            }

            const { results: metadataResults } = await getOrGenerateMetadataBatch(userDataRoot, [relativePath], type);
            const metadata = metadataResults[relativePath];

            if (!metadata) {
                return sendJson(c, { error: 'Could not generate metadata for file.' }, 404);
            }

            return sendJson(c, metadata);
        }

        // Handle multiple paths
        if (paths) {
            const results: Record<string, ImageMetadata | { error: string }> = {};
            const validPaths: string[] = [];

            // Validate all paths first
            for (const relativePath of paths) {
                try {
                    validatePath(relativePath);
                    validPaths.push(relativePath);
                } catch (error) {
                    if (!(error instanceof Error)) throw error;
                    results[relativePath] = { error: error.message };
                }
            }

            // Process all valid paths in a single batch
            const { results: batchMetadata } = await getOrGenerateMetadataBatch(userDataRoot, validPaths, type);

            for (const relativePath of validPaths) {
                if (batchMetadata[relativePath]) {
                    results[relativePath] = batchMetadata[relativePath];
                } else {
                    results[relativePath] = { error: 'File not found or could not process.' };
                }
            }

            return sendJson(c, results);
        }

        return sendJson(c, { error: 'Invalid request format.' }, 400);
    } catch (error) {
        return internalError(c, 'API error', error);
    }
});

/** Read the index, optionally filtering image paths by prefix. */
router.post('/all', async (c) => {
    try {
        const userDataRoot = getUser(c).directories.root;
        const prefix = String(getBody<'POST /api/image-metadata/all'>(c).prefix || '');
        const index = await readMetadataIndex(userDataRoot);

        // If prefix specified, filter to only matching paths
        if (prefix) {
            const filteredImages: MetadataIndex['images'] = {};
            for (const [key, value] of Object.entries(index.images)) {
                if (key.startsWith(prefix)) {
                    filteredImages[key] = value;
                }
            }
            return sendJson(c, { version: index.version, images: filteredImages });
        }

        return sendJson(c, index);
    } catch (error) {
        return internalError(c, 'Failed to read metadata index', error);
    }
});
