/**
 * Generic image metadata service.
 * Provides on-demand metadata generation with file mtime-based caching.
 */

import * as fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { imageSize } from 'image-size';
import writeFileAtomic from 'write-file-atomic';
import express from 'express';
import { describePicture, isAnimated as isAnimatedPicture } from '../images.js';
import { createTurns, getConfigValue, isPathUnderParent, uuidv4 } from '../util.js';

export const METADATA_FILE = 'image-metadata.json';

/**
 * @typedef {Object} ImageMetadata
 * @property {string} [hash] - SHA-256 hash of the image file.
 * @property {number} [aspectRatio] - Aspect ratio (width / height) of the image.
 * @property {boolean} [isAnimated] - Whether the image is animated.
 * @property {string} [dominantColor] - Dominant color in hex format (e.g., '#RRGGBB').
 * @property {string[]} folderIds - Array of virtual folder IDs the image belongs to.
 * @property {number} [addedTimestamp] - Timestamp when the image was added.
 * @property {number} [thumbnailResolution] - Thumbnail resolution (width * height) for cache invalidation.
 * @property {number} [mtime] - File modification time for cache invalidation (internal use).
 */

/**
 * @typedef {Object} MetadataIndex
 * @property {number} version - Metadata version.
 * @property {Object.<string, ImageMetadata>} images - Mapping of relative paths to their metadata.
 * @property {Array<{id: string, name: string, thumbnailFile: string}>} folders - Virtual folders.
 */

/**
 * @typedef {'bg' | 'avatar' | 'persona'} ThumbnailType
 */

/** @type {Record<string, number[]>} */
export const thumbnailDimensions = {
    bg: getConfigValue('thumbnails.dimensions.bg', [160, 90]),
    avatar: getConfigValue('thumbnails.dimensions.avatar', [96, 144]),
    persona: getConfigValue('thumbnails.dimensions.persona', [96, 144]),
};

/**
 * Gets the configured resolution for a given thumbnail type.
 * @param {ThumbnailType} type Thumbnail type
 * @returns {number} Resolution (width * height)
 */
export function getThumbnailResolution(type) {
    const dims = thumbnailDimensions[type];
    if (Array.isArray(dims) && dims.length >= 2) {
        return Number(dims[0]) * Number(dims[1]);
    }
    return 0;
}

/**
 * Generates metadata for a single image file.
 * @param {string} filePath - The full path to the image file.
 * @param {ThumbnailType} type - The thumbnail type for resolution calculation.
 * @returns {Promise<ImageMetadata>} A metadata object. Throws an error if processing fails.
 */
export async function generateImageMetadata(filePath, type) {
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
            console.warn('[ImageMetadata] Failed to calculate average color:', error.message);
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
 * @param {string} userDataRoot - Path to the user data directory root
 * @returns {Promise<MetadataIndex>} The metadata index. It is empty when there is no file yet, and when the file
 * does not hold JSON. Any other failure to read it throws: an index that is taken for empty is written back empty.
 */
export async function readMetadataIndex(userDataRoot) {
    const indexPath = path.join(userDataRoot, METADATA_FILE);
    try {
        return JSON.parse(await fs.readFile(indexPath, 'utf8'));
    } catch (error) {
        if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) {
            throw error;
        }
        return { version: 1, images: {}, folders: [] };
    }
}

/**
 * Writes the centralized metadata index to the user data root.
 * @param {string} userDataRoot - Path to the user data directory root
 * @param {MetadataIndex} metadata - The metadata to write
 */
export async function writeMetadataIndex(userDataRoot, metadata) {
    const indexPath = path.join(userDataRoot, METADATA_FILE);
    const jsonString = JSON.stringify(metadata, null, 4);
    await writeFileAtomic(indexPath, jsonString, 'utf8');
}

/** How many times a request reads a picture that keeps being replaced while it is read. */
const MAX_READINGS = 3;

/**
 * The turns of the changes of each index, by its user data root.
 * @type {Map<string, ReturnType<typeof createTurns>>}
 */
const turnsOfIndexes = new Map();

/**
 * Reads the index, lets a function change it, and writes it if it changed. The changes of an index happen one at a
 * time, in the order in which they were asked for. Reading a picture does not hold the server, so a request could
 * otherwise write an index that it read before another request changed it, and undo that change.
 * @template T
 * @param {string} userDataRoot - Path to the user data directory root
 * @param {(index: MetadataIndex) => T | Promise<T>} change - Changes the index. Nothing is written if it throws.
 * @returns {Promise<T>} What the function gives
 */
function changeIndex(userDataRoot, change) {
    const inTurn = turnsOfIndexes.get(userDataRoot) ?? createTurns();
    turnsOfIndexes.set(userDataRoot, inTurn);
    return inTurn(async () => {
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
 * @param {string} userDataRoot - Path to the user data directory root
 * @param {string[]} relativePaths - Array of relative paths from userDataRoot
 * @param {ThumbnailType} type - The thumbnail type for resolution calculation.
 * @returns {Promise<{results: Object.<string, ImageMetadata>}>} Results map
 */
export async function getOrGenerateMetadataBatch(userDataRoot, relativePaths, type) {
    /** @param {string} relativePath Path of a picture @returns {string} Its key in the index, with forward slashes */
    const toKey = (relativePath) => relativePath.replaceAll(path.sep, path.posix.sep);
    /** @param {string} relativePath Path of a picture @returns {Promise<number|undefined>} When it last changed */
    const readMtime = (relativePath) =>
        fs.stat(path.join(userDataRoot, relativePath)).then(
            (stats) => stats.mtimeMs,
            () => undefined,
        );

    // A picture that is asked for twice is read once.
    const paths = [...new Set(relativePaths)];
    /** @type {Map<string, ImageMetadata>} What was read of each picture, with the time of its file then */
    const generated = new Map();
    /**
     * How many times each picture was read, readable or not, and the time of its file the last time.
     * @type {Map<string, { mtime: number|undefined, times: number }>}
     */
    const readings = new Map();

    for (;;) {
        // The whole answer is what the index holds in one turn, so that it agrees with itself.
        const { results, unread } = await changeIndex(userDataRoot, async (index) => {
            /** @type {Object.<string, ImageMetadata>} */
            const results = {};
            /** @type {string[]} */
            const unread = [];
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
                console.warn(`[ImageMetadata] Failed to generate metadata for ${relativePath}:`, error.message);
            }
        }
    }
}

/**
 * Removes metadata for an image from the centralized index.
 * @param {string} userDataRoot - Path to the user data directory root
 * @param {string} relativePath - The relative path to remove
 */
export async function removeMetadata(userDataRoot, relativePath) {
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

/**
 * Updates metadata for an image (e.g., after rename).
 * @param {string} userDataRoot - Path to the user data directory root
 * @param {string} oldRelativePath - The old relative path
 * @param {string} newRelativePath - The new relative path
 * @returns {Promise<ImageMetadata|null>} The updated metadata
 */
export function renameMetadata(userDataRoot, oldRelativePath, newRelativePath) {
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

/**
 * Cleans up orphaned entries from the metadata index.
 * Iterates over all entries and removes those whose files no longer exist.
 * @param {string} userDataRoot - Path to the user data directory root
 * @returns {Promise<string[]>} Array of removed paths
 */
export async function cleanupOrphanedMetadata(userDataRoot) {
    const orphanedPaths = await changeIndex(userDataRoot, async (index) => {
        const orphanedPaths = [];

        for (const relativePath of Object.keys(index.images)) {
            const fullPath = path.resolve(userDataRoot, relativePath);

            if (!isPathUnderParent(userDataRoot, fullPath)) {
                orphanedPaths.push(relativePath);
                delete index.images[relativePath];
                continue;
            }

            try {
                await fs.access(fullPath);
            } catch {
                // File doesn't exist, mark for removal
                orphanedPaths.push(relativePath);
                delete index.images[relativePath];
            }
        }

        return orphanedPaths;
    });

    if (orphanedPaths.length > 0) {
        console.log(`[ImageMetadata] Cleaned up ${orphanedPaths.length} orphaned metadata entries`);
    }

    return orphanedPaths;
}

/**
 * Creates a new virtual folder.
 * @param {string} userDataRoot
 * @param {string} name
 * @returns {Promise<{id: string, name: string, thumbnailFile: string}>}
 */
export function createFolder(userDataRoot, name) {
    return changeIndex(userDataRoot, (index) => {
        const folder = { id: uuidv4(), name, thumbnailFile: '' };
        index.folders.push(folder);
        return folder;
    });
}

/**
 * Sets thumbnail files for multiple folders in a single atomic read-modify-write.
 * Folders not found in the index are silently skipped.
 * @param {string} userDataRoot
 * @param {{id: string, thumbnailFile: string}[]} updates
 * @returns {Promise<void>}
 */
export function setFolderThumbnailsBatch(userDataRoot, updates) {
    return changeIndex(userDataRoot, (index) => {
        for (const { id, thumbnailFile } of updates) {
            const folder = index.folders.find((f) => f.id === id);
            if (folder) {
                folder.thumbnailFile = thumbnailFile;
            }
        }
    });
}

/**
 * Renames or updates a virtual folder.
 * @param {string} userDataRoot
 * @param {string} folderId
 * @param {{name?: string, thumbnailFile?: string}} updates
 * @returns {Promise<{id: string, name: string, thumbnailFile: string}>}
 */
export function updateFolder(userDataRoot, folderId, updates) {
    return changeIndex(userDataRoot, (index) => {
        const folder = index.folders.find((f) => f.id === folderId);
        if (!folder) throw new Error(`Folder '${folderId}' not found.`);
        if (updates.name !== undefined) folder.name = updates.name;
        if (updates.thumbnailFile !== undefined) folder.thumbnailFile = updates.thumbnailFile;
        return folder;
    });
}

/**
 * Deletes a virtual folder and removes its ID from all images.
 * @param {string} userDataRoot
 * @param {string} folderId
 * @returns {Promise<void>}
 */
export function deleteFolder(userDataRoot, folderId) {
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

/**
 * Assigns images to a folder.
 * @param {string} userDataRoot
 * @param {string} folderId
 * @param {string[]} relativePaths
 * @returns {Promise<void>}
 */
export function assignImagesToFolder(userDataRoot, folderId, relativePaths) {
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

/**
 * Unassigns images from a folder.
 * @param {string} userDataRoot
 * @param {string} folderId
 * @param {string[]} relativePaths
 * @returns {Promise<void>}
 */
export function unassignImagesFromFolder(userDataRoot, folderId, relativePaths) {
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

export const router = express.Router();

/**
 * POST /api/image-metadata/folders/get
 * List all virtual folders.
 */
router.post('/folders/get', async function (request, response) {
    try {
        const index = await readMetadataIndex(request.user.directories.root);
        return response.json(index.folders || []);
    } catch (error) {
        console.error('[ImageMetadata] Folders list error:', error);
        return response.status(500).json({ error: 'Internal server error.' });
    }
});

/**
 * POST /api/image-metadata/folders/create
 * Create a new folder. Body: { name: string }
 */
router.post('/folders/create', async function (request, response) {
    try {
        const { name } = request.body;
        if (!name || typeof name !== 'string') {
            return response.status(400).json({ error: '"name" is required.' });
        }
        const folder = await createFolder(request.user.directories.root, name.trim());
        return response.json(folder);
    } catch (error) {
        console.error('[ImageMetadata] Folder create error:', error);
        return response.status(500).json({ error: 'Internal server error.' });
    }
});

/**
 * POST /api/image-metadata/folders/set-thumbnails
 * Batch-set thumbnail files for multiple folders in one write. Body: { updates: [{id, thumbnailFile}] }
 */
router.post('/folders/set-thumbnails', async function (request, response) {
    try {
        const { updates } = request.body;
        if (!Array.isArray(updates) || updates.some((u) => !u.id || typeof u.thumbnailFile !== 'string')) {
            return response.status(400).json({ error: '"updates" must be an array of {id, thumbnailFile}.' });
        }
        await setFolderThumbnailsBatch(request.user.directories.root, updates);
        return response.json({ ok: true });
    } catch (error) {
        console.error('[ImageMetadata] Folder set-thumbnails error:', error);
        return response.status(500).json({ error: 'Internal server error.' });
    }
});

/**
 * POST /api/image-metadata/folders/update
 * Update a folder. Body: { id: string, name?: string, thumbnailFile?: string }
 */
router.post('/folders/update', async function (request, response) {
    try {
        const { id, ...updates } = request.body;
        if (!id || typeof id !== 'string') {
            return response.status(400).json({ error: '"id" is required.' });
        }
        const folder = await updateFolder(request.user.directories.root, id, updates);
        return response.json(folder);
    } catch (error) {
        if (error.message.includes('not found')) {
            return response.status(404).json({ error: error.message });
        }
        console.error('[ImageMetadata] Folder update error:', error);
        return response.status(500).json({ error: 'Internal server error.' });
    }
});

/**
 * POST /api/image-metadata/folders/delete
 * Delete a folder and unassign all images. Body: { id: string }
 */
router.post('/folders/delete', async function (request, response) {
    try {
        const { id } = request.body;
        if (!id || typeof id !== 'string') {
            return response.status(400).json({ error: '"id" is required.' });
        }
        await deleteFolder(request.user.directories.root, id);
        return response.json({ ok: true });
    } catch (error) {
        if (error.message.includes('not found')) {
            return response.status(404).json({ error: error.message });
        }
        console.error('[ImageMetadata] Folder delete error:', error);
        return response.status(500).json({ error: 'Internal server error.' });
    }
});

/**
 * POST /api/image-metadata/folders/assign
 * Assign images to a folder. Body: { id: string, paths: string[] }
 */
router.post('/folders/assign', async function (request, response) {
    try {
        const { id, paths } = request.body;
        if (!id || typeof id !== 'string') {
            return response.status(400).json({ error: '"id" is required.' });
        }
        if (!Array.isArray(paths)) {
            return response.status(400).json({ error: '"paths" array is required.' });
        }
        await assignImagesToFolder(request.user.directories.root, id, paths);
        return response.json({ ok: true });
    } catch (error) {
        if (error.message.includes('not found')) {
            return response.status(404).json({ error: error.message });
        }
        console.error('[ImageMetadata] Folder assign error:', error);
        return response.status(500).json({ error: 'Internal server error.' });
    }
});

/**
 * POST /api/image-metadata/folders/unassign
 * Unassign images from a folder. Body: { id: string, paths: string[] }
 */
router.post('/folders/unassign', async function (request, response) {
    try {
        const { id, paths } = request.body;
        if (!id || typeof id !== 'string') {
            return response.status(400).json({ error: '"id" is required.' });
        }
        if (!Array.isArray(paths)) {
            return response.status(400).json({ error: '"paths" array is required.' });
        }
        await unassignImagesFromFolder(request.user.directories.root, id, paths);
        return response.json({ ok: true });
    } catch (error) {
        console.error('[ImageMetadata] Folder unassign error:', error);
        return response.status(500).json({ error: 'Internal server error.' });
    }
});

/**
 * POST /api/image-metadata
 * Get metadata for image(s) by path.
 */
router.post('/', async function (request, response) {
    try {
        const { path: singlePath, paths, type } = request.body;

        if (!singlePath && !paths) {
            return response.status(400).json({ error: 'Either "path" or "paths" is required.' });
        }

        const userDataRoot = request.user.directories.root;

        // Helper to validate a path is under user data directory
        const validatePath = (relativePath) => {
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
                return response.status(404).json({ error: 'File not found.' });
            }

            const { results: metadataResults } = await getOrGenerateMetadataBatch(userDataRoot, [relativePath], type);
            const metadata = metadataResults[relativePath];

            if (!metadata) {
                return response.status(404).json({ error: 'Could not generate metadata for file.' });
            }

            return response.json(metadata);
        }

        // Handle multiple paths
        if (paths && Array.isArray(paths)) {
            /** @type {Object.<string, ImageMetadata|{error: string}>} */
            const results = {};
            const validPaths = [];

            // Validate all paths first
            for (const relativePath of paths) {
                try {
                    validatePath(relativePath);
                    validPaths.push(relativePath);
                } catch (error) {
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

            return response.json(results);
        }

        return response.status(400).json({ error: 'Invalid request format.' });
    } catch (error) {
        console.error('[ImageMetadata] API error:', error);
        return response.status(500).json({ error: 'Internal server error.' });
    }
});

/**
 * POST /api/image-metadata/all
 * Get all metadata from the index.
 * @body {string} [prefix] - Optional path prefix to filter results
 */
router.post('/all', async function (request, response) {
    try {
        const userDataRoot = request.user.directories.root;
        const prefix = String(request.body.prefix || '');
        const index = await readMetadataIndex(userDataRoot);

        // If prefix specified, filter to only matching paths
        if (prefix) {
            const filteredImages = {};
            for (const [key, value] of Object.entries(index.images)) {
                if (key.startsWith(prefix)) {
                    filteredImages[key] = value;
                }
            }
            return response.json({ version: index.version, images: filteredImages });
        }

        return response.json(index);
    } catch (error) {
        console.error('[ImageMetadata] Failed to read metadata index:', error);
        return response.status(500).json({ error: 'Internal server error.' });
    }
});

/**
 * POST /api/image-metadata/cleanup
 * Clean up orphaned metadata entries (files that no longer exist).
 */
router.post('/cleanup', async function (request, response) {
    try {
        const userDataRoot = request.user.directories.root;
        const removed = await cleanupOrphanedMetadata(userDataRoot);
        return response.json({ removed, count: removed.length });
    } catch (error) {
        console.error('[ImageMetadata] Cleanup error:', error);
        return response.status(500).json({ error: 'Internal server error.' });
    }
});
