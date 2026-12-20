import fs from 'node:fs';
import path from 'node:path';

import sanitize from 'sanitize-filename';

import { invalidateThumbnail } from './thumbnails.js';
import {
    thumbnailDimensions,
    readMetadataIndex,
    renameMetadata,
    removeMetadata,
    getOrGenerateMetadataBatch,
} from './image-metadata.js';
import { getImages } from '../util.ts';
import { validateFileName } from '../middleware/validateFileName.ts';
import { createRouter, getBody, getUpload, getUser, send, sendJson, sendStatus } from '../routing.js';

export const router = createRouter();

router.post('/all', async (c) => {
    try {
        const { directories } = getUser(c);
        const images = getImages(directories.backgrounds);
        const config = { width: thumbnailDimensions.bg[0], height: thumbnailDimensions.bg[1] };

        // Get metadata for all images to provide isAnimated flag to client
        const relativePaths = images.map((img) => path.join('backgrounds', img));
        const { results: metadataMap } = await getOrGenerateMetadataBatch(directories.root, relativePaths, 'bg');

        // Build response with metadata for each image
        const imagesWithMetadata = images.map((img) => {
            const relativePath = path.join('backgrounds', img);
            const metadata = metadataMap[relativePath];
            return {
                filename: img,
                isAnimated: metadata?.isAnimated ?? false,
            };
        });

        return sendJson(c, { images: imagesWithMetadata, config });
    } catch (error) {
        console.error('[Backgrounds] Error fetching backgrounds:', error);
        return sendJson(c, { error: 'Failed to fetch backgrounds' }, 500);
    }
});

/**
 * POST /api/backgrounds/folders
 * Returns folders and per-image folderIds from the metadata index.
 * Loaded separately from /all to avoid blocking image rendering.
 */
router.post('/folders', async (c) => {
    try {
        const index = await readMetadataIndex(getUser(c).directories.root);
        const folders = index.folders || [];

        // Build a slim map of image → folderIds for the frontend
        /** @type {Object.<string, string[]>} */
        const imageFolderMap = {};
        for (const [relativePath, meta] of Object.entries(index.images)) {
            if (Array.isArray(meta.folderIds) && meta.folderIds.length > 0) {
                // Strip the directory prefix to get just the filename
                const filename = relativePath.split('/').pop() || relativePath;
                imageFolderMap[filename] = meta.folderIds;
            }
        }

        return sendJson(c, { folders, imageFolderMap });
    } catch (error) {
        console.error('[Backgrounds] Folders endpoint error:', error);
        return sendJson(c, { error: 'Internal server error.' }, 500);
    }
});

router.post('/delete', validateFileName('bg'), async (c) => {
    try {
        const body = getBody(c);
        const { directories } = getUser(c);
        if (!body) return sendStatus(c, 400);

        if (body.bg !== sanitize(body.bg)) {
            console.error('Malicious bg name prevented');
            return sendStatus(c, 403);
        }

        const fileName = path.join(directories.backgrounds, sanitize(body.bg));

        if (!fs.existsSync(fileName)) {
            console.error('BG file not found');
            return sendStatus(c, 400);
        }

        fs.unlinkSync(fileName);
        invalidateThumbnail(directories, 'bg', body.bg);

        // Remove metadata for deleted image
        const relativePath = path.join('backgrounds', body.bg);
        await removeMetadata(directories.root, relativePath).catch((err) => {
            console.warn('[Backgrounds] Failed to remove metadata:', err.message);
        });

        return send(c, 'ok');
    } catch (err) {
        console.error(err);
        return sendStatus(c, 500);
    }
});

router.post('/rename', async (c) => {
    try {
        const body = getBody(c);
        const { directories } = getUser(c);
        if (!body) return sendStatus(c, 400);

        const oldFileName = path.join(directories.backgrounds, sanitize(body.old_bg));
        const newFileName = path.join(directories.backgrounds, sanitize(body.new_bg));

        if (!fs.existsSync(oldFileName)) {
            console.error('BG file not found');
            return sendStatus(c, 400);
        }

        if (fs.existsSync(newFileName)) {
            console.error('New BG file already exists');
            return sendStatus(c, 400);
        }

        fs.copyFileSync(oldFileName, newFileName);
        fs.unlinkSync(oldFileName);
        invalidateThumbnail(directories, 'bg', body.old_bg);

        // Update metadata for renamed image
        const oldRelativePath = path.join('backgrounds', body.old_bg);
        const newRelativePath = path.join('backgrounds', body.new_bg);
        await renameMetadata(directories.root, oldRelativePath, newRelativePath).catch((err) => {
            console.warn('[Backgrounds] Failed to rename metadata:', err.message);
        });

        return send(c, 'ok');
    } catch (err) {
        console.error(err);
        return sendStatus(c, 500);
    }
});

router.post('/upload', async (c) => {
    try {
        const file = getUpload(c);
        const { directories } = getUser(c);
        if (!getBody(c) || !file) return sendStatus(c, 400);

        const img_path = path.join(file.destination, file.filename);
        const filename = sanitize(file.originalname);
        fs.copyFileSync(img_path, path.join(directories.backgrounds, filename));
        fs.unlinkSync(img_path);
        invalidateThumbnail(directories, 'bg', filename);

        // Generate metadata for the new image
        const relativePath = path.join('backgrounds', filename);
        await getOrGenerateMetadataBatch(directories.root, [relativePath], 'bg').catch((err) => {
            console.warn('[Backgrounds] Failed to generate metadata for upload:', err.message);
        });

        return send(c, filename);
    } catch (err) {
        console.error(err);
        return sendStatus(c, 500);
    }
});
