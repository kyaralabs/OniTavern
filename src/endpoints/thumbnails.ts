import fs from 'node:fs';
import path from 'node:path';

import sanitize from 'sanitize-filename';
import { sync as writeFileAtomicSync } from 'write-file-atomic';

import type { UserDirectoryList } from '../users.ts';
import { isAnimated, makeThumbnail } from '../images.ts';
import { getConfigValue, invalidateFirefoxCache } from '../util.ts';
import { isThumbnailType, thumbnailDimensions as dimensions } from './image-metadata.ts';
import { createRouter, getQuery, getUser, sendFile, sendStatus } from '../routing.js';

export const router = createRouter();

const SKIPPED_EXTENSIONS = new Set(['.apng', '.mp4', '.webm', '.avi', '.mkv', '.flv', '.gif']);

const thumbnailsEnabled = getConfigValue('thumbnails.enabled', true, 'boolean');
const quality = Math.min(100, Math.max(1, parseInt(String(getConfigValue('thumbnails.quality', 95, 'number')))));
const pngFormat = String(getConfigValue('thumbnails.format', 'jpg')).toLowerCase().trim() === 'png';

export type ThumbnailType = keyof typeof dimensions;

export function thumbnailFolders(directories: UserDirectoryList, type: ThumbnailType) {
    switch (type) {
        case 'bg':
            return { cache: directories.thumbnailsBg, original: directories.backgrounds };
        case 'avatar':
            return { cache: directories.thumbnailsAvatar, original: directories.characters };
        case 'persona':
            return { cache: directories.thumbnailsPersona, original: directories.avatars };
    }
}

/**
 * The thumbnails that are being made, by their path. Invalidating a thumbnail takes it out, and a thumbnail that is
 * no longer here when it is made is not written: its picture was replaced or removed meanwhile.
 */
const beingMade: Map<string, Promise<boolean>> = new Map();

/** How many times a request makes the thumbnail of a picture that keeps being replaced while it is made. */
const MAX_ATTEMPTS = 3;

/** Removes the generated thumbnail from the disk. */
export function invalidateThumbnail(directories: UserDirectoryList, type: ThumbnailType, file: string) {
    const { cache } = thumbnailFolders(directories, type);

    const pathToThumbnail = path.join(cache, sanitize(file));

    beingMade.delete(pathToThumbnail);
    if (fs.existsSync(pathToThumbnail)) {
        fs.unlinkSync(pathToThumbnail);
    }
}

/**
 * Generates the thumbnail of a file and writes it. None is written for a file that is missing or cannot be read,
 * and for an animation, which the client shows itself. Requests for a thumbnail that is being made wait for that
 * one. A thumbnail that was invalidated while it was made is not written: its picture was replaced or removed.
 * @returns Whether the thumbnail was still wanted once it was made
 */
function generateThumbnail(
    pathToThumbnail: string,
    originalFolder: string,
    type: ThumbnailType,
    file: string,
): Promise<boolean> {
    const isWanted = (): boolean => beingMade.get(pathToThumbnail) === thumbnailMade;
    const makeAndWrite = async (): Promise<boolean> => {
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
            if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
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

router.get('/', async (c) => {
    try {
        const { directories } = getUser(c);
        const { file: rawFile, type } = getQuery(c);
        if (typeof rawFile !== 'string' || !isThumbnailType(type)) {
            return sendStatus(c, 400);
        }

        const file = sanitize(rawFile);
        if (file !== rawFile) return sendStatus(c, 403);

        const { cache, original } = thumbnailFolders(directories, type);
        const serveOriginal = () => {
            const pathToOriginalFile = path.resolve(path.join(original, file));
            if (!fs.existsSync(pathToOriginalFile)) return sendStatus(c, 404);
            invalidateFirefoxCache(pathToOriginalFile, c.env.incoming, c.env.outgoing);
            return sendFile(c, pathToOriginalFile);
        };

        // An animation or a video, by its name, gets no thumbnail.
        if (!thumbnailsEnabled || SKIPPED_EXTENSIONS.has(path.extname(file).toLowerCase())) {
            return serveOriginal();
        }

        const pathToCachedFile = path.join(cache, file);

        // A picture that was replaced while its thumbnail was made gets the thumbnail of the file as it is then.
        // One that keeps being replaced is answered with the file itself.
        for (let attempt = 0; attempt < MAX_ATTEMPTS && !fs.existsSync(pathToCachedFile); attempt++) {
            if (await generateThumbnail(pathToCachedFile, original, type, file)) {
                break;
            }
        }

        if (fs.existsSync(pathToCachedFile)) {
            invalidateFirefoxCache(pathToCachedFile, c.env.incoming, c.env.outgoing);
            return sendFile(c, file, { root: cache, dotfiles: 'allow' });
        }

        // There is no thumbnail for an animation, or for a file that cannot be read as a picture. A file that is
        // not there gets a 404, so that the frontend can display a placeholder.
        return serveOriginal();
    } catch (error) {
        console.error('Failed getting thumbnail', error);
        return sendStatus(c, 500);
    }
});
