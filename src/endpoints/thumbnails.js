import fs from 'node:fs';
import path from 'node:path';

import express from 'express';
import sanitize from 'sanitize-filename';
import { sync as writeFileAtomicSync } from 'write-file-atomic';

import { isAnimated, makeThumbnail } from '../images.js';
import { getConfigValue, invalidateFirefoxCache } from '../util.js';
import { thumbnailDimensions as dimensions } from './image-metadata.js';

export const publicRouter = express.Router();
export const apiRouter = express.Router();

const SKIPPED_EXTENSIONS = new Set(['.apng', '.mp4', '.webm', '.avi', '.mkv', '.flv', '.gif']);

const thumbnailsEnabled = !!getConfigValue('thumbnails.enabled', true, 'boolean');
const quality = Math.min(100, Math.max(1, parseInt(getConfigValue('thumbnails.quality', 95, 'number'))));
const pngFormat = String(getConfigValue('thumbnails.format', 'jpg')).toLowerCase().trim() === 'png';

/**
 * @typedef {'bg' | 'avatar' | 'persona'} ThumbnailType
 */

/**
 * Gets a path to thumbnail folder based on the type.
 * @param {import('../users.js').UserDirectoryList} directories User directories
 * @param {ThumbnailType} type Thumbnail type
 * @returns {string} Path to the thumbnails folder
 */
function getThumbnailFolder(directories, type) {
    let thumbnailFolder;

    switch (type) {
        case 'bg':
            thumbnailFolder = directories.thumbnailsBg;
            break;
        case 'avatar':
            thumbnailFolder = directories.thumbnailsAvatar;
            break;
        case 'persona':
            thumbnailFolder = directories.thumbnailsPersona;
            break;
    }

    return thumbnailFolder;
}

/**
 * Gets a path to the original images folder based on the type.
 * @param {import('../users.js').UserDirectoryList} directories User directories
 * @param {ThumbnailType} type Thumbnail type
 * @returns {string} Path to the original images folder
 */
function getOriginalFolder(directories, type) {
    let originalFolder;

    switch (type) {
        case 'bg':
            originalFolder = directories.backgrounds;
            break;
        case 'avatar':
            originalFolder = directories.characters;
            break;
        case 'persona':
            originalFolder = directories.avatars;
            break;
    }

    return originalFolder;
}

/**
 * The thumbnails that are being made, by their path. Invalidating a thumbnail takes it out, and a thumbnail that is
 * no longer here when it is made is not written: its picture was replaced or removed meanwhile.
 * @type {Map<string, Promise<boolean>>}
 */
const beingMade = new Map();

/** How many times a request makes the thumbnail of a picture that keeps being replaced while it is made. */
const MAX_ATTEMPTS = 3;

/**
 * Removes the generated thumbnail from the disk.
 * @param {import('../users.js').UserDirectoryList} directories User directories
 * @param {ThumbnailType} type Type of the thumbnail
 * @param {string} file Name of the file
 */
export function invalidateThumbnail(directories, type, file) {
    const folder = getThumbnailFolder(directories, type);
    if (folder === undefined) throw new Error('Invalid thumbnail type');

    const pathToThumbnail = path.join(folder, sanitize(file));

    beingMade.delete(pathToThumbnail);
    if (fs.existsSync(pathToThumbnail)) {
        fs.unlinkSync(pathToThumbnail);
    }
}

/**
 * Generates the thumbnail of a file and writes it. None is written for a file that is missing or cannot be read,
 * and for an animation, which the client shows itself. Requests for a thumbnail that is being made wait for that
 * one. A thumbnail that was invalidated while it was made is not written: its picture was replaced or removed.
 * @param {import('../users.js').UserDirectoryList} directories User directories
 * @param {ThumbnailType} type Type of the thumbnail
 * @param {string} file Name of the file
 * @returns {Promise<boolean>} Whether the thumbnail was still wanted once it was made
 */
function generateThumbnail(directories, type, file) {
    const thumbnailFolder = getThumbnailFolder(directories, type);
    const originalFolder = getOriginalFolder(directories, type);
    if (thumbnailFolder === undefined || originalFolder === undefined) throw new Error('Invalid thumbnail type');

    const pathToThumbnail = path.join(thumbnailFolder, file);
    const isWanted = () => beingMade.get(pathToThumbnail) === thumbnailMade;
    const makeAndWrite = async () => {
        try {
            const original = await fs.promises.readFile(path.join(originalFolder, file));
            if (!isAnimated(original)) {
                const [width, height] = dimensions[type];
                const thumbnail = await makeThumbnail(original, {
                    width,
                    height,
                    // A background keeps its shape; an avatar is cut to the shape of the thumbnail.
                    keepsShape: type === 'bg',
                    isPng: pngFormat,
                    quality,
                });
                if (isWanted()) {
                    writeFileAtomicSync(pathToThumbnail, thumbnail);
                }
            }
        } catch (error) {
            // A file that is not there is answered with 404, and is nothing to report.
            if (error.code !== 'ENOENT') {
                console.error(`[Thumbnails] Failed to process image ${file}:`, error);
            }
        }

        const wasWanted = isWanted();
        if (wasWanted) {
            beingMade.delete(pathToThumbnail);
        }
        return wasWanted;
    };

    const thumbnailMade = beingMade.get(pathToThumbnail) ?? makeAndWrite();
    beingMade.set(pathToThumbnail, thumbnailMade);
    return thumbnailMade;
}

/**
 * Public endpoint for serving thumbnails.
 * @param {express.Request} request - The Express request object.
 * @param {express.Response} response - The Express response object.
 */
publicRouter.get('/', async function (request, response) {
    try {
        const { file: rawFile, type } = request.query;
        if (typeof rawFile !== 'string' || typeof type !== 'string') return response.sendStatus(400);
        if (!(type === 'bg' || type === 'avatar' || type === 'persona')) {
            return response.sendStatus(400);
        }

        const file = sanitize(rawFile);
        if (file !== rawFile) return response.sendStatus(403);

        const serveOriginal = () => {
            const folder = getOriginalFolder(request.user.directories, type);
            const pathToOriginalFile = path.resolve(path.join(folder, file));
            if (!fs.existsSync(pathToOriginalFile)) return response.sendStatus(404);
            invalidateFirefoxCache(pathToOriginalFile, request, response);
            return response.sendFile(pathToOriginalFile);
        };

        // An animation or a video, by its name, gets no thumbnail.
        if (!thumbnailsEnabled || SKIPPED_EXTENSIONS.has(path.extname(file).toLowerCase())) {
            return serveOriginal();
        }

        const thumbnailFolder = getThumbnailFolder(request.user.directories, type);
        const pathToCachedFile = path.join(thumbnailFolder, file);

        // A picture that was replaced while its thumbnail was made gets the thumbnail of the file as it is then.
        // One that keeps being replaced is answered with the file itself.
        for (let attempt = 0; attempt < MAX_ATTEMPTS && !fs.existsSync(pathToCachedFile); attempt++) {
            if (await generateThumbnail(request.user.directories, type, file)) {
                break;
            }
        }

        if (fs.existsSync(pathToCachedFile)) {
            invalidateFirefoxCache(pathToCachedFile, request, response);
            return response.sendFile(file, { root: thumbnailFolder, dotfiles: 'allow' });
        }

        // There is no thumbnail for an animation, or for a file that cannot be read as a picture. A file that is
        // not there gets a 404, so that the frontend can display a placeholder.
        return serveOriginal();
    } catch (error) {
        console.error('Failed getting thumbnail', error);
        return response.sendStatus(500);
    }
});

export const router = express.Router();
router.use(publicRouter);
router.use(apiRouter);
