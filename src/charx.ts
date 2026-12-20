import fs from 'node:fs';
import path from 'node:path';
import _ from 'lodash';
import sanitize from 'sanitize-filename';
import { sync as writeFileAtomicSync } from 'write-file-atomic';
import { extractFileFromZipBuffer, extractFilesFromZipBuffer, normalizeZipEntryPath, ensureDirectory } from './util.ts';
import type { UserDirectoryList } from './users.ts';
import { DEFAULT_AVATAR_PATH } from './constants.ts';

// 'embeded://' is intentional - RisuAI exports use this misspelling
const CHARX_EMBEDDED_URI_PREFIXES = ['embeded://', 'embedded://', '__asset:'];
const CHARX_IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'apng', 'avif', 'bmp', 'jfif']);
const CHARX_SPRITE_TYPES = new Set(['emotion', 'expression']);
const CHARX_BACKGROUND_TYPES = new Set(['background']);

// ZIP local file header signature: PK\x03\x04
const ZIP_SIGNATURE = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

/**
 * Find ZIP data start (handles SFX/self-extracting archives).
 * @returns Data starting at ZIP signature, or original if not found
 */
function findZipStart(data: ArrayBuffer): ArrayBuffer {
    const index = Buffer.from(data).indexOf(ZIP_SIGNATURE);
    return index > 0 ? data.slice(index) : data;
}

type CharXAsset = {
    /** Asset type (emotion, expression, background, etc.) */
    type: string;
    /** Asset name from metadata */
    name: string;
    /** File extension (lowercase, no dot) */
    ext: string;
    /** Normalized path within the ZIP archive */
    zipPath: string;
    /** Original index in assets array */
    order: number;
};

type StoredAsset = Pick<CharXAsset, 'name' | 'ext' | 'zipPath'> & {
    storageCategory: 'sprite' | 'background' | 'misc';
    baseName: string;
};

type CharXCard = {
    spec: string;
    name: string;
    data?: { name?: string; assets?: { uri?: unknown; ext?: unknown; type?: unknown; name?: unknown }[] };
};

export class CharXParser {
    readonly #data: ArrayBuffer;

    constructor(data: ArrayBuffer) {
        // Handle SFX (self-extracting) ZIP archives by finding the actual ZIP start
        this.#data = findZipStart(data);
    }

    /** Parse the CharX archive and extract card data and assets. */
    async parse() {
        console.info('Importing from CharX');
        const cardBuffer = await extractFileFromZipBuffer(this.#data, 'card.json');

        if (!cardBuffer) {
            throw new Error('Failed to extract card.json from CharX file');
        }

        const card: CharXCard = JSON.parse(cardBuffer.toString());

        if (card.spec === undefined) {
            throw new Error('Invalid CharX card file: missing spec field');
        }

        const embeddedAssets = this.collectCharXAssets(card);
        const iconAsset = this.pickCharXIconAsset(embeddedAssets);
        const auxiliaryAssets = this.mapCharXAssetsForStorage(embeddedAssets);

        const archivePaths = new Set<string>();
        if (iconAsset) archivePaths.add(iconAsset.zipPath);
        for (const asset of auxiliaryAssets) archivePaths.add(asset.zipPath);
        const extractedBuffers = archivePaths.size
            ? await extractFilesFromZipBuffer(this.#data, [...archivePaths])
            : new Map<string, Buffer>();
        const avatar = (iconAsset && extractedBuffers.get(iconAsset.zipPath)) || DEFAULT_AVATAR_PATH;

        return { card, avatar, auxiliaryAssets, extractedBuffers };
    }

    private getEmbeddedZipPathFromUri(uri: unknown) {
        if (typeof uri !== 'string') {
            return null;
        }

        const trimmed = uri.trim();
        if (!trimmed) {
            return null;
        }

        const lower = trimmed.toLowerCase();
        for (const prefix of CHARX_EMBEDDED_URI_PREFIXES) {
            if (lower.startsWith(prefix)) {
                const rawPath = trimmed.slice(prefix.length);
                return normalizeZipEntryPath(rawPath);
            }
        }

        return null;
    }

    /** Normalize extension string: lowercase, strip leading dot. */
    private normalizeExtString(ext: unknown): string {
        if (typeof ext !== 'string') return '';
        return ext.trim().toLowerCase().replace(/^\./, '');
    }

    /**
     * Strip trailing image extension from asset name if present.
     * Handles cases like "image.png" with ext "png" → "image" (avoids "image.png.png")
     * @returns Name with trailing extension stripped if it matched
     */
    private stripTrailingImageExtension(name: string, expectedExt: string): string {
        if (!name || !expectedExt) return name;
        const lower = name.toLowerCase();
        // Check if name ends with the expected extension
        if (lower.endsWith(`.${expectedExt}`)) {
            return name.slice(0, -(expectedExt.length + 1));
        }
        // Also check for any known image extension at the end
        for (const ext of CHARX_IMAGE_EXTENSIONS) {
            if (lower.endsWith(`.${ext}`)) {
                return name.slice(0, -(ext.length + 1));
            }
        }
        return name;
    }

    private deriveCharXAssetExtension(assetExt: unknown, zipPath: string) {
        const metaExt = this.normalizeExtString(assetExt);
        const pathExt = this.normalizeExtString(path.extname(zipPath));
        return metaExt || pathExt;
    }

    private collectCharXAssets(card: CharXCard): CharXAsset[] {
        const assets = _.get(card, 'data.assets');
        if (!Array.isArray(assets)) {
            return [];
        }

        return assets
            .map((asset, index) => {
                if (!asset) {
                    return null;
                }

                const zipPath = this.getEmbeddedZipPathFromUri(asset.uri);
                if (!zipPath) {
                    return null;
                }

                const ext = this.deriveCharXAssetExtension(asset.ext, zipPath);
                const type = typeof asset.type === 'string' ? asset.type.toLowerCase() : '';
                const name = typeof asset.name === 'string' ? asset.name : '';

                return {
                    type,
                    name,
                    ext,
                    zipPath,
                    order: index,
                };
            })
            .filter((asset) => asset !== null);
    }

    private pickCharXIconAsset(assets: CharXAsset[]) {
        const iconAssets = assets.filter(
            (asset) => asset.type === 'icon' && CHARX_IMAGE_EXTENSIONS.has(asset.ext) && asset.zipPath,
        );
        if (iconAssets.length === 0) {
            return null;
        }

        const mainIcon = iconAssets.find((asset) => asset.name.toLowerCase() === 'main');
        return mainIcon || iconAssets[0];
    }

    /**
     * Normalize asset name for filesystem storage.
     * @param useHyphens Use hyphens instead of underscores (for sprites)
     */
    private getCharXAssetBaseName(name: string, fallback: string, useHyphens = false): string {
        const cleaned = name.trim();
        if (!cleaned) {
            return fallback.toLowerCase();
        }

        const separator = useHyphens ? '-' : '_';
        // Convert to lowercase, collapse non-alphanumeric runs to separator, trim edges
        const base = cleaned
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, separator)
            .replace(new RegExp(`^${separator}|${separator}$`, 'g'), '');

        if (!base) {
            return fallback.toLowerCase();
        }

        const sanitized = sanitize(base);
        return (sanitized || fallback).toLowerCase();
    }

    private mapCharXAssetsForStorage(assets: CharXAsset[]) {
        return assets.reduce<StoredAsset[]>((acc, asset) => {
            const { ext } = asset;
            if (!CHARX_IMAGE_EXTENSIONS.has(ext)) {
                return acc;
            }

            if (asset.type === 'icon' || asset.type === 'user_icon') {
                return acc;
            }

            let storageCategory: StoredAsset['storageCategory'];
            if (CHARX_SPRITE_TYPES.has(asset.type)) {
                storageCategory = 'sprite';
            } else if (CHARX_BACKGROUND_TYPES.has(asset.type)) {
                storageCategory = 'background';
            } else {
                storageCategory = 'misc';
            }

            // Use hyphens for sprites so ST's expression label extraction works correctly
            // (sprites.js extracts label via regex that splits on dash or dot)
            const useHyphens = storageCategory === 'sprite';
            // Strip trailing extension from name if present (e.g., "image.png" with ext "png")
            const nameWithoutExt = this.stripTrailingImageExtension(asset.name, ext);
            acc.push({
                ...asset,
                storageCategory,
                baseName: this.getCharXAssetBaseName(nameWithoutExt, `${storageCategory}-${asset.order}`, useHyphens),
            });

            return acc;
        }, []);
    }
}

/**
 * Delete existing file with same base name (any extension) before overwriting.
 * Matches ST's sprite upload behavior in sprites.js.
 */
function deleteExistingByBaseName(dirPath: string, baseName: string) {
    try {
        const files = fs
            .readdirSync(dirPath, { withFileTypes: true })
            .filter((f) => f.isFile())
            .map((f) => f.name);
        for (const file of files) {
            if (path.parse(file).name === baseName) {
                fs.unlinkSync(path.join(dirPath, file));
            }
        }
    } catch {
        // Directory doesn't exist yet or other error, that's fine
    }
}

/**
 * Persist extracted CharX assets to appropriate ST directories.
 * Note: Uses sync writes consistent with ST's existing file handling.
 */
export function persistCharXAssets(
    assets: StoredAsset[],
    bufferMap: Map<string, Buffer>,
    directories: Pick<UserDirectoryList, 'characters' | 'userImages'>,
    characterFolder: string,
) {
    const summary = { sprites: 0, backgrounds: 0, misc: 0 };
    if (!Array.isArray(assets) || assets.length === 0) {
        return summary;
    }

    // Assets live in a folder named after the character, so the name must be usable as a folder name
    if (typeof characterFolder !== 'string' || !characterFolder || sanitize(characterFolder) !== characterFolder) {
        console.warn('CharX: Character name cannot be used as a folder name, skipping auxiliary assets.');
        return summary;
    }

    // Create each directory lazily and retry if its creation failed.
    function directoryFor(root: string) {
        let directory: string | null = null;
        return () => {
            if (directory) return directory;
            const candidate = path.join(root, characterFolder);
            if (ensureDirectory(candidate)) directory = candidate;
            return directory;
        };
    }

    const ensureSpritesPath = directoryFor(directories.characters);
    const ensureMiscPath = directoryFor(directories.userImages);
    for (const asset of assets) {
        if (!asset?.zipPath) {
            continue;
        }
        const buffer = bufferMap.get(asset.zipPath);
        if (!buffer) {
            console.warn(`CharX: Asset ${asset.zipPath} missing or unsupported, skipping.`);
            continue;
        }

        try {
            if (asset.storageCategory === 'sprite') {
                const targetDir = ensureSpritesPath();
                if (!targetDir) {
                    continue;
                }
                // Delete existing sprite with same base name (any extension) - matches sprites.js behavior
                deleteExistingByBaseName(targetDir, asset.baseName);
                const filePath = path.join(targetDir, `${asset.baseName}.${asset.ext || 'png'}`);
                writeFileAtomicSync(filePath, buffer);
                summary.sprites += 1;
                continue;
            }

            if (asset.storageCategory === 'background') {
                // Store in character-specific backgrounds folder: characters/{charName}/backgrounds/
                const backgroundDir = path.join(directories.characters, characterFolder, 'backgrounds');
                if (!ensureDirectory(backgroundDir)) {
                    continue;
                }
                // Delete existing background with same base name
                deleteExistingByBaseName(backgroundDir, asset.baseName);
                const fileName = `${asset.baseName}.${asset.ext || 'png'}`;
                const filePath = path.join(backgroundDir, fileName);
                writeFileAtomicSync(filePath, buffer);
                summary.backgrounds += 1;
                continue;
            }

            if (asset.storageCategory === 'misc') {
                const miscDir = ensureMiscPath();
                if (!miscDir) {
                    continue;
                }
                // Overwrite existing misc asset with same name
                const filePath = path.join(miscDir, `${asset.baseName}.${asset.ext || 'png'}`);
                writeFileAtomicSync(filePath, buffer);
                summary.misc += 1;
            }
        } catch (error) {
            console.warn(
                `CharX: Failed to save asset "${asset.name}": ${error instanceof Error ? error.message : String(error)}`,
            );
        }
    }

    return summary;
}
