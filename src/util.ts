import path from 'node:path';
import fs from 'node:fs';
import process from 'node:process';
import { pipeline } from 'node:stream';
import { Buffer } from 'node:buffer';
import os from 'node:os';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { spawnSync } from 'node:child_process';

import yaml from 'yaml';
import _ from 'lodash';
import yauzl from 'yauzl';
import mime from 'mime-types';
import { simpleGit } from 'simple-git';
import chalk from 'chalk';
import bytes from 'bytes';
import { LOG_LEVELS, CHAT_COMPLETION_SOURCES, MEDIA_REQUEST_TYPE } from './constants.ts';
import { serverDirectory } from './server-directory.ts';
import { sync as writeFileAtomicSync } from 'write-file-atomic';
import { isFirefox } from './http-common.ts';

/** Only recovery reads the parsed config directly. Other settings go through getConfigValue. */
type Config = { dataRoot?: string };
let CACHED_CONFIG: Config | undefined;
let CONFIG_PATH: string | null = null;

/**
 * Converts a configuration key to an environment variable key.
 * @example keyToEnv('extensions.enabled') // 'SILLYTAVERN_EXTENSIONS_ENABLED'
 */
export const keyToEnv = (key: string): string => 'SILLYTAVERN_' + String(key).toUpperCase().replace(/\./g, '_');

/** Set the config file path. */
export function setConfigFilePath(configFilePath: string) {
    if (CONFIG_PATH !== null) {
        console.error(
            color.red('Config file path already set. Please restart the server to change the config file path.'),
        );
    }
    CONFIG_PATH = path.resolve(configFilePath);
}

/** Returns the config object from the config.yaml file. */
export function getConfig(): Config {
    if (CONFIG_PATH === null) {
        console.trace();
        console.error(color.red('No config file path set. Please set the config file path using setConfigFilePath().'));
        process.exit(1);
    }
    if (CACHED_CONFIG) {
        return CACHED_CONFIG;
    }
    if (!fs.existsSync(CONFIG_PATH)) {
        console.error(
            color.red(
                'No config file found. Please create a config.yaml file. The default config file can be found in the /default folder.',
            ),
        );
        console.error(color.red('The program will now exit.'));
        process.exit(1);
    }

    try {
        const config: Config = yaml.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
        CACHED_CONFIG = config;
        return config;
    } catch (error) {
        console.error(color.red('FATAL: Failed to read config.yaml. Please check the file for syntax errors.'));
        console.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
    }
}

/**
 * Returns the value for the given key from the config object.
 * @param defaultValue Default value to return if the key is not found
 */
export function getConfigValue(key: string, defaultValue: boolean, typeConverter: 'boolean'): boolean;
export function getConfigValue(key: string, defaultValue: number, typeConverter: 'number'): number;
export function getConfigValue(key: string, defaultValue: null, typeConverter: 'number'): number | null;
export function getConfigValue(key: string): unknown;
/** Environment overrides for scalar settings are strings. Pass the number or boolean converter to require that type. */
export function getConfigValue<T>(key: string, defaultValue: T): T;
export function getConfigValue(
    key: string,
    defaultValue: unknown = null,
    typeConverter: 'number' | 'boolean' | null = null,
): unknown {
    function _getValue(): unknown {
        const envKey = keyToEnv(key);
        const envValue = process.env[envKey];
        if (envValue !== undefined) {
            const needsJsonParse = defaultValue && typeof defaultValue === 'object';
            return needsJsonParse ? (tryParse(envValue) ?? defaultValue) : envValue;
        }
        const config = getConfig();
        return _.get(config, key, defaultValue);
    }

    const value = _getValue();
    switch (typeConverter) {
        case 'number': {
            const parsed = parseFloat(String(value));
            return Number.isNaN(parsed) ? defaultValue : parsed;
        }
        case 'boolean':
            return toBoolean(value);
        default:
            return value;
    }
}

/** Encodes the Basic Auth header value for the given user and password. */
export function getBasicAuthHeader(auth: string | null | undefined): string {
    const encoded = Buffer.from(`${auth}`).toString('base64');
    return `Basic ${encoded}`;
}

let systemGitAvailable: boolean | undefined;

/** Checks once whether a `git` binary can be run, and remembers the answer. */
function isSystemGitAvailable(): boolean {
    systemGitAvailable ??= spawnSync('git', ['--version'], { stdio: 'ignore' }).status === 0;
    return systemGitAvailable;
}

/**
 * Returns the version of the running instance. Get the version from the package.json file and the git revision.
 * Also returns an agent string, `SillyTavern:<version>:Cohee#1207`, which the browser exposes as `CLIENT_VERSION`.
 * Extensions read the version from it, so keep its format.
 */
export async function getVersion(): Promise<{
    agent: string;
    pkgVersion: string;
    gitRevision: string | null;
    gitBranch: string | null;
    commitDate: string | null;
    isLatest: boolean;
}> {
    let pkgVersion = 'UNKNOWN';
    let gitRevision: string | null = null;
    let gitBranch: string | null = null;
    let commitDate: string | null = null;
    let isLatest = true;

    try {
        const pkgJson: { version: string } = JSON.parse(
            fs.readFileSync(path.join(serverDirectory, 'package.json'), 'utf8'),
        );
        pkgVersion = pkgJson.version;
        if (isSystemGitAvailable()) {
            const git = simpleGit({ baseDir: serverDirectory });
            gitRevision = await git.revparse(['--short', 'HEAD']);
            gitBranch = await git.revparse(['--abbrev-ref', 'HEAD']);
            commitDate = await git.show(['-s', '--format=%ci', gitRevision]);

            const trackingBranch = await git.revparse(['--abbrev-ref', '@{u}']);

            // Might fail, but exception is caught. Just don't run anything relevant after in this block...
            const localLatest = await git.revparse(['HEAD']);
            const remoteLatest = await git.revparse([trackingBranch]);
            isLatest = localLatest === remoteLatest;
        }
    } catch {
        // suppress exception
    }

    const agent = `SillyTavern:${pkgVersion}:Cohee#1207`;
    return { agent, pkgVersion, gitRevision, gitBranch, commitDate: commitDate?.trim() ?? null, isLatest };
}

/**
 * Delays the current async function by the given amount of milliseconds.
 * @returns Promise that resolves after the given amount of milliseconds
 */
export function delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Formats a byte size into a human-readable string with units */
export function formatBytes(numBytes: number): string {
    return bytes.format(numBytes) ?? '';
}

/**
 * Extracts a file with given extension from an ArrayBuffer containing a ZIP archive.
 * @returns Buffer containing the extracted file. Null if the file was not found.
 */
export async function extractFileFromZipBuffer(
    archiveBuffer: ArrayBufferLike,
    fileExtension: string,
): Promise<Buffer | null> {
    return await new Promise((resolve) => {
        try {
            yauzl.fromBuffer(Buffer.from(archiveBuffer), { lazyEntries: true }, (err, zipfile) => {
                if (err) {
                    console.warn(`Error opening ZIP file: ${err.message}`);
                    return resolve(null);
                }

                zipfile.readEntry();

                zipfile.on('entry', (entry: yauzl.Entry) => {
                    if (entry.fileName.endsWith(fileExtension) && !entry.fileName.startsWith('__MACOSX')) {
                        zipfile.openReadStream(entry, (err, readStream) => {
                            if (err) {
                                console.warn(`Error opening read stream: ${err.message}`);
                                return zipfile.readEntry();
                            } else {
                                const chunks: Buffer[] = [];
                                readStream.on('data', (chunk: Buffer) => {
                                    chunks.push(chunk);
                                });

                                readStream.on('end', () => {
                                    const buffer = Buffer.concat(chunks);
                                    resolve(buffer);
                                    zipfile.readEntry(); // Continue to the next entry
                                });

                                readStream.on('error', (err) => {
                                    console.warn(`Error reading stream: ${err.message}`);
                                    zipfile.readEntry();
                                });
                            }
                        });
                    } else {
                        zipfile.readEntry();
                    }
                });

                zipfile.on('error', (err) => {
                    console.warn('ZIP processing error', err);
                    resolve(null);
                });

                zipfile.on('end', () => resolve(null));
            });
        } catch (error) {
            console.warn('Failed to process ZIP buffer', error);
            resolve(null);
        }
    });
}

/** Normalizes a ZIP entry path for safe extraction. */
export function normalizeZipEntryPath(entryName: string): string | null {
    if (typeof entryName !== 'string') {
        return null;
    }

    let normalized = entryName.replace(/\\/g, '/').trim();

    if (!normalized) {
        return null;
    }

    normalized = normalized.replace(/^\.\/+/g, '');
    normalized = path.posix.normalize(normalized);

    if (!normalized || normalized === '.' || normalized.startsWith('..')) {
        return null;
    }

    if (normalized.startsWith('/')) {
        normalized = normalized.slice(1);
    }

    return normalized;
}

/**
 * Extracts multiple files from an ArrayBuffer containing a ZIP archive.
 * @returns Map of normalized paths to their extracted buffers
 */
export async function extractFilesFromZipBuffer(
    archiveBuffer: ArrayBufferLike,
    fileNames: string[],
): Promise<Map<string, Buffer>> {
    const targets = new Set<string>();

    if (Array.isArray(fileNames)) {
        for (const fileName of fileNames) {
            const normalized = normalizeZipEntryPath(fileName);
            if (normalized) targets.add(normalized);
        }
    }

    if (targets.size === 0) {
        return new Map();
    }

    return await new Promise((resolve) => {
        const results = new Map<string, Buffer>();

        try {
            yauzl.fromBuffer(Buffer.from(archiveBuffer), { lazyEntries: true }, (err, zipfile) => {
                if (err) {
                    console.warn(`Error opening ZIP file: ${err.message}`);
                    return resolve(results);
                }

                let finished = false;
                const finalize = () => {
                    if (finished) {
                        return;
                    }
                    finished = true;
                    resolve(results);
                };

                zipfile.readEntry();

                zipfile.on('entry', (entry: yauzl.Entry) => {
                    const normalizedEntry = normalizeZipEntryPath(entry.fileName);
                    if (!normalizedEntry || !targets.has(normalizedEntry)) {
                        return zipfile.readEntry();
                    }

                    zipfile.openReadStream(entry, (streamErr, readStream) => {
                        if (streamErr) {
                            console.warn(`Error opening read stream: ${streamErr.message}`);
                            return zipfile.readEntry();
                        }

                        const chunks: Buffer[] = [];
                        readStream.on('data', (chunk: Buffer) => {
                            chunks.push(chunk);
                        });

                        readStream.on('end', () => {
                            results.set(normalizedEntry, Buffer.concat(chunks));
                            targets.delete(normalizedEntry);

                            if (targets.size === 0) {
                                finalize();
                            } else {
                                zipfile.readEntry();
                            }
                        });

                        readStream.on('error', (streamError) => {
                            console.warn(`Error reading stream: ${streamError.message}`);
                            zipfile.readEntry();
                        });
                    });
                });

                zipfile.on('error', (zipError) => {
                    console.warn('ZIP processing error', zipError);
                    finalize();
                });

                zipfile.on('close', () => {
                    finalize();
                });

                zipfile.on('end', () => {
                    finalize();
                });
            });
        } catch (error) {
            console.warn('Failed to process ZIP buffer', error);
            resolve(results);
        }
    });
}

/**
 * Ensures a directory exists, creating it if necessary.
 * @returns True if the directory exists or was created, false on error
 */
export function ensureDirectory(dirPath: string): boolean {
    try {
        if (!fs.existsSync(dirPath)) {
            fs.mkdirSync(dirPath, { recursive: true });
        } else if (!fs.statSync(dirPath).isDirectory()) {
            console.warn(`ensureDirectory: Path ${dirPath} exists and is not a directory.`);
            return false;
        }
        return true;
    } catch (error) {
        console.error(`ensureDirectory: Failed to prepare directory ${dirPath}`, error);
        return false;
    }
}

/** Extracts all images from a ZIP archive. */
export async function getImageBuffers(zipFilePath: string): Promise<[string, Buffer][]> {
    return new Promise((resolve, reject) => {
        // Check if the zip file exists
        if (!fs.existsSync(zipFilePath)) {
            reject(new Error('File not found'));
            return;
        }

        const imageBuffers: [string, Buffer][] = [];

        yauzl.open(zipFilePath, { lazyEntries: true }, (err, zipfile) => {
            if (err) {
                reject(err);
            } else {
                zipfile.readEntry();
                zipfile.on('entry', (entry: yauzl.Entry) => {
                    const mimeType = mime.lookup(entry.fileName);
                    if (mimeType && mimeType.startsWith('image/') && !entry.fileName.startsWith('__MACOSX')) {
                        zipfile.openReadStream(entry, (err, readStream) => {
                            if (err) {
                                reject(err);
                            } else {
                                const chunks: Buffer[] = [];
                                readStream.on('data', (chunk: Buffer) => {
                                    chunks.push(chunk);
                                });

                                readStream.on('end', () => {
                                    imageBuffers.push([path.parse(entry.fileName).base, Buffer.concat(chunks)]);
                                    zipfile.readEntry(); // Continue to the next entry
                                });
                            }
                        });
                    } else {
                        zipfile.readEntry(); // Continue to the next entry
                    }
                });

                zipfile.on('end', () => {
                    resolve(imageBuffers);
                });

                zipfile.on('error', (err) => {
                    reject(err);
                });
            }
        });
    });
}

/** Gets all chunks of data from the given readable stream. */
export async function readAllChunks(readableStream: NodeJS.ReadableStream): Promise<Buffer[]> {
    return new Promise((resolve, reject) => {
        // Consume the readable stream
        const chunks: Buffer[] = [];
        readableStream.on('data', (chunk: Buffer) => {
            chunks.push(chunk);
        });

        readableStream.on('end', () => {
            resolve(chunks);
        });

        readableStream.on('error', (error) => {
            console.error('Error while reading the stream:', error);
            reject();
        });
    });
}

/**
 * Creates a precisely-sized ArrayBuffer from a Uint8Array view such as a Node Buffer.
 * This avoids leaking unrelated bytes from the underlying backing store.
 */
export function getArrayBufferSlice(view: Uint8Array<ArrayBuffer>): ArrayBuffer {
    if (!(view instanceof Uint8Array)) {
        throw new TypeError('Expected Uint8Array');
    }

    return view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength);
}

function isObject(item: unknown): item is Record<string, unknown> {
    return item !== null && typeof item === 'object' && !Array.isArray(item);
}

export function deepMerge(target: unknown, source: unknown): Record<string, unknown> {
    const output: Record<string, unknown> = Object.assign({}, target);
    if (isObject(target) && isObject(source)) {
        for (const [key, value] of Object.entries(source)) {
            if (isObject(value) && key in target) {
                output[key] = deepMerge(target[key], value);
            } else {
                Object.assign(output, { [key]: value });
            }
        }
    }
    return output;
}

export const color = chalk;

/** Gets a random UUIDv4 string. */
export function uuidv4(): string {
    return crypto.randomUUID();
}

/**
 * Gets a humanized date time string from a given timestamp.
 * @param timestamp Timestamp in milliseconds
 * @returns Humanized date time string in the format `YYYY-MM-DD@HHhMMmSSsMSms`
 */
export function humanizedDateTime(timestamp: number = Date.now()): string {
    const date = new Date(timestamp);
    const pad = (value: number, width = 2) => String(value).padStart(width, '0');
    const day = [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((value) => pad(value)).join('-');
    const time = `${pad(date.getHours())}h${pad(date.getMinutes())}m${pad(date.getSeconds())}s${pad(date.getMilliseconds(), 3)}ms`;
    return `${day}@${time}`;
}

export function tryParse<T = unknown>(str: unknown): T | undefined {
    try {
        return JSON.parse(String(str));
    } catch {
        return undefined;
    }
}

/**
 * Takes a path to a client-accessible file in the data folder and converts it to a relative URL segment that the
 * client can fetch it from. This involves stripping the data root path prefix and always using `/` as the separator.
 * @param root The root of the user data folder.
 * @returns The relative URL path from which the client can access the file.
 */
export function clientRelativePath(root: string, inputPath: string) {
    if (!inputPath.startsWith(root)) {
        throw new Error('Input path does not start with the root directory');
    }

    return inputPath.slice(root.length).split(path.sep).join('/');
}

/**
 * Returns a name that is unique among the names that exist.
 * @returns A unique name. Null if no unique name could be found in `maxTries`.
 */
export function getUniqueName(
    baseName: string,
    exists: (name: string) => boolean,
    {
        nameBuilder = null,
        maxTries = 1000,
        startIndex = 1,
    }: {
        /**
         * Function to build the name.
         * Starts with the index provided by `startIndex` (default is 1). If not provided, uses "${baseName} (${i})".
         */
        nameBuilder?: ((baseName: string, i: number) => string) | null;
        /** The maximum number of tries to find a unique name. Default is 1000. */
        maxTries?: number;
        /**
         * The index to start with when building the name. Default is 1.
         * When set to 0, the intention is to also check if the basename (without applied index) is free.
         */
        startIndex?: number;
    } = {},
): string | null {
    nameBuilder ??= (baseName, i) => (i === 0 ? baseName : `${baseName} (${i})`);
    let i = startIndex;
    let name;
    while (i < maxTries + startIndex) {
        name = nameBuilder(baseName, i);
        if (!exists(name)) {
            return name;
        }
        i++;
    }
    return null;
}

/** Provides safe replacements for characters in filenames. Intended for use with sanitize() from the sanitize-filename package. */
export function sanitizeSafeCharacterReplacements(char: string): string {
    return '_';
}

/**
 * Strip the last file extension from a given file name. If there are multiple extensions, only the last is removed.
 * @returns The file name, sans extension
 */
export function removeFileExtension(filename: string) {
    return filename.replace(/\.[^.]+$/, '');
}

export function generateTimestamp() {
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    const hours = String(now.getHours()).padStart(2, '0');
    const minutes = String(now.getMinutes()).padStart(2, '0');
    const seconds = String(now.getSeconds()).padStart(2, '0');

    return `${year}${month}${day}-${hours}${minutes}${seconds}`;
}

/**
 * Remove old backups with the given prefix from a specified directory.
 * @param compareNames Sort oldest first when modification times tie.
 * @param limit Maximum number of backups to keep. If null, the limit is determined by the `backups.common.numberOfBackups` config value.
 */
export function removeOldBackups(
    directory: string,
    prefix: string,
    limit: number | null = null,
    compareNames?: (a: string, b: string) => number,
) {
    const MAX_BACKUPS = limit ?? getConfigValue('backups.common.numberOfBackups', 50, 'number');

    const files = fs.readdirSync(directory).filter((f) => f.startsWith(prefix));
    if (files.length > MAX_BACKUPS) {
        const dated = files.map((name) => {
            const file = path.join(directory, name);
            return { file, time: fs.statSync(file).mtimeMs };
        });
        dated.sort((a, b) => a.time - b.time || compareNames?.(a.file, b.file) || 0);

        for (const { file } of dated.slice(0, Math.ceil(dated.length - MAX_BACKUPS))) {
            fs.unlinkSync(file);
        }
    }
}

/**
 * Get a list of images in a directory.
 * @param type Bitwise flag representing media types to include
 */
export function getImages(
    directoryPath: string,
    sortBy: 'name' | 'date' | 'none' = 'name',
    type: number = MEDIA_REQUEST_TYPE.IMAGE,
): string[] {
    const files = fs
        .readdirSync(directoryPath, { withFileTypes: true })
        .filter((dirent) => dirent.isFile())
        .map((dirent) => dirent.name)
        .filter((file) => {
            const fileType = mime.lookup(file);
            if (!fileType) {
                return false;
            }
            if (type & MEDIA_REQUEST_TYPE.IMAGE && fileType.startsWith('image/')) {
                return true;
            }
            if (type & MEDIA_REQUEST_TYPE.VIDEO && fileType.startsWith('video/')) {
                return true;
            }
            if (type & MEDIA_REQUEST_TYPE.AUDIO && fileType.startsWith('audio/')) {
                return true;
            }
            return false;
        });

    switch (sortBy) {
        case 'name':
            return files.sort(Intl.Collator().compare);
        case 'date': {
            const mtimes = new Map<string, number>();
            for (const file of files) {
                try {
                    mtimes.set(file, fs.statSync(path.join(directoryPath, file)).mtimeMs);
                } catch (err) {
                    if (!(err instanceof Error && 'code' in err && err.code === 'ENOENT')) {
                        throw err;
                    }
                    mtimes.set(file, 0);
                }
            }
            return files.sort((a, b) => (mtimes.get(a) ?? 0) - (mtimes.get(b) ?? 0));
        }
        default:
            return files;
    }
}

/**
 * Gives a signal that aborts when the visitor leaves before the answer is complete.
 * @returns The signal, for the requests made on behalf of the visitor.
 */
export function disconnectSignal(response: import('node:http').ServerResponse): AbortSignal {
    const controller = new AbortController();
    response.on('close', () => {
        if (!response.writableEnded) {
            controller.abort();
        }
    });
    return controller.signal;
}

/** Pipe a fetch() response to a Node response, including status code. */
export async function forwardFetchResponse(
    from: import('node-fetch').Response,
    to: import('node:http').ServerResponse,
): Promise<void> {
    let statusCode = from.status;
    const statusText = from.statusText;

    // Avoid sending 401 responses as they reset the client Basic auth.
    // This can produce an interesting artifact as "400 Unauthorized", but it's not out of spec.
    // https://www.rfc-editor.org/rfc/rfc9110.html#name-overview-of-status-codes
    // "The reason phrases listed here are only recommendations -- they can be replaced by local
    //  equivalents or left out altogether without affecting the protocol."
    if (statusCode === 401) {
        statusCode = 400;
    }

    to.statusCode = statusCode;
    to.statusMessage = statusText;

    if (!from.ok) {
        try {
            const rawErrorText = await from.text();
            const detail = rawErrorText || 'Unknown error occurred';

            console.warn(`Streaming request failed with status ${from.status} ${statusText}: ${detail}`);
            to.end(rawErrorText, 'utf-8');
        } catch {
            console.warn(`Streaming request failed with status ${from.status} ${statusText}: Unknown error occurred`);
            to.end();
        }

        return;
    }

    if (!from.body) {
        to.end();
        return;
    }

    // Ends the answer when the reply ends, closes the connection to the provider when the visitor leaves, and
    // cuts the answer when the provider cuts its reply.
    pipeline(from.body, to, (error) => {
        if (error) {
            console.warn(`Streaming request cut short: ${error.message}`);
        } else {
            console.info('Streaming request finished');
        }
    });
}

/**
 * Adds YAML-serialized object to the object.
 */
export function mergeObjectWithYaml(obj: object, yamlString: string) {
    if (!yamlString) {
        return;
    }

    try {
        const parsedObject: unknown = yaml.parse(yamlString);

        if (Array.isArray(parsedObject)) {
            for (const item of parsedObject) {
                if (typeof item === 'object' && item && !Array.isArray(item)) {
                    Object.assign(obj, item);
                }
            }
        } else if (parsedObject && typeof parsedObject === 'object') {
            Object.assign(obj, parsedObject);
        }
    } catch {
        // Do nothing
    }
}

/** Removes keys from the object by YAML-serialized array. */
export function excludeKeysByYaml(obj: Record<string, unknown>, yamlString: string): void {
    if (!yamlString) {
        return;
    }

    try {
        const parsedObject: unknown = yaml.parse(yamlString);

        if (Array.isArray(parsedObject)) {
            parsedObject.forEach((key) => {
                delete obj[key];
            });
        } else if (parsedObject && typeof parsedObject === 'object') {
            Object.keys(parsedObject).forEach((key) => {
                delete obj[key];
            });
        } else if (typeof parsedObject === 'string') {
            delete obj[parsedObject];
        }
    } catch {
        // Do nothing
    }
}

/** Removes trailing slash and /v1 from a string. */
export function trimV1(str: string): string {
    return String(str ?? '')
        .replace(/\/$/, '')
        .replace(/\/v1$/, '');
}

/** Removes trailing slash from a string. */
export function trimTrailingSlash(str: string): string {
    return String(str ?? '').replace(/\/$/, '');
}

/**
 * Simple TTL memory cache.
 */
export class Cache<T> {
    private readonly cache = new Map<string, { value: T; expiry: number }>();
    private readonly ttl: number;
    /** @param ttl Time to live in milliseconds */
    constructor(ttl: number) {
        this.ttl = ttl;
    }

    /** Gets a value from the cache. */
    get(key: string) {
        const value = this.cache.get(key);
        if (value && value.expiry > Date.now()) {
            return value.value;
        }

        // Cache miss or expired, remove the key
        this.cache.delete(key);
        return null;
    }

    /** Sets a value in the cache. */
    set(key: string, value: T) {
        this.cache.set(key, {
            value,
            expiry: Date.now() + this.ttl,
        });
    }

    /** Removes a value from the cache. */
    remove(key: string) {
        this.cache.delete(key);
    }

    /**
     * Clears the cache.
     */
    clear() {
        this.cache.clear();
    }
}

/** Removes color formatting from a text string. */
export function removeColorFormatting(text: string): string {
    // ANSI escape codes for colors are usually in the format \x1b[<codes>m
    return text.replace(/\x1b\[\d{1,2}(;\d{1,2})*m/g, '');
}

/** Gets a separator string repeated n times. */
export function getSeparator(n: number): string {
    return '='.repeat(n);
}

/** Checks if the string is a valid URL. */
export function isValidUrl(url: string): boolean {
    try {
        new URL(url);
        return true;
    } catch (error) {
        return false;
    }
}

/** removes starting `[` or ending `]` from hostname. */
export function urlHostnameToIPv6(hostname: string): string {
    if (hostname.startsWith('[')) {
        hostname = hostname.slice(1);
    }
    if (hostname.endsWith(']')) {
        hostname = hostname.slice(0, -1);
    }
    return hostname;
}

type IPQueryResult = {
    /** Whether the computer has any IPv6 address, including (`::1`). */
    hasIPv6Any: boolean;
    /** Whether the computer has any IPv4 address, including (`127.0.0.1`). */
    hasIPv4Any: boolean;
    /** Whether the computer has local IPv6 address (`::1`). */
    hasIPv6Local: boolean;
    /** Whether the computer has local IPv4 address (`127.0.0.1`). */
    hasIPv4Local: boolean;
};
/** Check the network interfaces for IPv6 and IPv4 addresses. */
export async function getHasIP(): Promise<IPQueryResult> {
    let hasIPv6Any = false;
    let hasIPv6Local = false;

    let hasIPv4Any = false;
    let hasIPv4Local = false;

    const interfaces = os.networkInterfaces();

    for (const iface of Object.values(interfaces)) {
        if (iface === undefined) {
            continue;
        }

        for (const info of iface) {
            if (info.family === 'IPv6') {
                hasIPv6Any = true;
                if (info.address === '::1') {
                    hasIPv6Local = true;
                }
            }

            if (info.family === 'IPv4') {
                hasIPv4Any = true;
                if (info.address === '127.0.0.1') {
                    hasIPv4Local = true;
                }
            }
            if (hasIPv6Any && hasIPv4Any && hasIPv6Local && hasIPv4Local) break;
        }
        if (hasIPv6Any && hasIPv4Any && hasIPv6Local && hasIPv4Local) break;
    }

    return { hasIPv6Any, hasIPv4Any, hasIPv6Local, hasIPv4Local };
}

/**
 * Converts various JavaScript primitives to boolean values.
 * Handles special case for "true"/"false" strings (case-insensitive)
 */
export function toBoolean(value: unknown): boolean {
    // Handle string values case-insensitively
    if (typeof value === 'string') {
        // Trim and convert to lowercase for case-insensitive comparison
        const trimmedLower = value.trim().toLowerCase();

        // Handle explicit "true"/"false" strings
        if (trimmedLower === 'true') return true;
        if (trimmedLower === 'false') return false;
    }

    // Handle all other JavaScript values based on their "truthiness"
    return Boolean(value);
}

/** Converts 'true' and 'false' and leaves other values (including 'auto') unchanged. */
export function stringToBool<T extends string | boolean | null | undefined>(str: T): boolean | T {
    const value = String(str).trim().toLowerCase();
    if (value === 'true') return true;
    if (value === 'false') return false;
    return str;
}

/**
 * Setup the minimum log level
 */
export function setupLogLevel() {
    const logLevel = getConfigValue('logging.minLogLevel', LOG_LEVELS.DEBUG, 'number');

    globalThis.console.debug = logLevel <= LOG_LEVELS.DEBUG ? console.debug : () => {};
    globalThis.console.info = logLevel <= LOG_LEVELS.INFO ? console.info : () => {};
    globalThis.console.warn = logLevel <= LOG_LEVELS.WARN ? console.warn : () => {};
    globalThis.console.error = logLevel <= LOG_LEVELS.ERROR ? console.error : () => {};
}

/**
 * MemoryLimitedMap class that limits the memory usage of string values.
 */
export class MemoryLimitedMap {
    private readonly maxMemory: number;
    private currentMemory = 0;
    private readonly map = new Map<string, string>();
    private readonly queue = new Set<string>();

    /**
     * Creates an instance of MemoryLimitedMap.
     * @param cacheCapacity Maximum memory usage in human-readable format (e.g., '1 GB').
     */
    constructor(cacheCapacity: string) {
        this.maxMemory = bytes.parse(cacheCapacity) ?? 0;
    }

    /**
     * Estimates the memory usage of a string in bytes.
     * Assumes each character occupies 2 bytes (UTF-16).
     */
    static estimateStringSize(str: string): number {
        return str ? str.length * 2 : 0;
    }

    /**
     * Adds or updates a key-value pair in the map.
     * If adding the new value exceeds the memory limit, evicts oldest entries.
     */
    set(key: string, value: string) {
        if (this.maxMemory <= 0) {
            return;
        }

        if (typeof key !== 'string' || typeof value !== 'string') {
            return;
        }

        const newValueSize = MemoryLimitedMap.estimateStringSize(value);

        // If the new value itself exceeds the max memory, reject it
        if (newValueSize > this.maxMemory) {
            return;
        }

        // Updating an entry moves it to the back of the eviction queue without
        // changing the iteration order of the map.
        const oldValue = this.map.get(key);
        if (oldValue !== undefined) {
            this.currentMemory -= MemoryLimitedMap.estimateStringSize(oldValue);
            this.queue.delete(key);
        }
        for (const oldestKey of this.queue) {
            if (this.currentMemory + newValueSize <= this.maxMemory) break;
            this.delete(oldestKey);
        }

        // Add the new key-value pair
        this.map.set(key, value);
        this.queue.add(key);
        this.currentMemory += newValueSize;
    }

    /** Retrieves the value associated with the given key. */
    get(key: string): string | undefined {
        return this.map.get(key);
    }

    /** Checks if the map contains the given key. */
    has(key: string): boolean {
        return this.map.has(key);
    }

    /**
     * Deletes the key-value pair associated with the given key.
     * @returns Returns true if the key was found and deleted, else false.
     */
    delete(key: string): boolean {
        const value = this.map.get(key);
        if (value === undefined) return false;
        this.queue.delete(key);
        this.currentMemory -= MemoryLimitedMap.estimateStringSize(value);
        return this.map.delete(key);
    }

    /**
     * Clears all entries from the map.
     */
    clear() {
        this.map.clear();
        this.queue.clear();
        this.currentMemory = 0;
    }

    /** Returns the number of key-value pairs in the map. */
    size(): number {
        return this.map.size;
    }

    /** Returns the current memory usage in bytes. */
    totalMemory(): number {
        return this.currentMemory;
    }

    /** Returns an iterator over the keys in the map. */
    keys(): IterableIterator<string> {
        return this.map.keys();
    }

    /** Returns an iterator over the values in the map. */
    values(): IterableIterator<string> {
        return this.map.values();
    }

    /** Iterates over the map in insertion order. */
    forEach(callback: (value: string, key: string, map: this) => void) {
        this.map.forEach((value, key) => {
            callback(value, key, this);
        });
    }

    /** Makes the MemoryLimitedMap iterable. */
    [Symbol.iterator]() {
        return this.map[Symbol.iterator]();
    }
}

/** Read a UTF-8 file if it exists. */
export function safeReadFileSync(filePath: string): string | null {
    return fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : null;
}

/** Set the title of the terminal window */
export function setWindowTitle(title: string) {
    if (process.platform === 'win32') {
        process.title = title;
    } else {
        process.stdout.write(`\x1b]2;${title}\x1b\x5c`);
    }
}

/**
 * Parses a JSON string and applies a mutation function to the parsed object.
 * @param mutation Mutation function to apply to the parsed JSON object
 */
export function mutateJsonString(jsonString: string, mutation: (value: Record<string, unknown>) => void): string {
    try {
        const json: Record<string, unknown> = JSON.parse(jsonString);
        mutation(json);
        return JSON.stringify(json);
    } catch (error) {
        console.error('Error parsing or mutating JSON:', error);
        return jsonString;
    }
}

/** Sets the permissions of a file or directory to be writable. */
export function setPermissionsSync(targetPath: string) {
    /** Appends writable permission to the file mode. */
    function appendWritablePermission(filePath: string, stats: fs.Stats) {
        const currentMode = stats.mode;
        const newMode = currentMode | 0o200;
        if (newMode != currentMode) {
            fs.chmodSync(filePath, newMode);
        }
    }

    try {
        const stats = fs.statSync(targetPath);

        if (stats.isDirectory()) {
            appendWritablePermission(targetPath, stats);
            const files = fs.readdirSync(targetPath);

            files.forEach((file) => {
                setPermissionsSync(path.join(targetPath, file));
            });
        } else {
            appendWritablePermission(targetPath, stats);
        }
    } catch (error) {
        console.error(`Error setting write permissions for ${targetPath}:`, error);
    }
}

/**
 * Checks if a child path is under a parent path.
 * @returns Returns true if the child path is under the parent path, false otherwise
 */
export function isPathUnderParent(parentPath: string, childPath: string): boolean {
    const normalizedParent = path.normalize(parentPath);
    const normalizedChild = path.normalize(childPath);

    const relativePath = path.relative(normalizedParent, normalizedChild);

    return relativePath !== '..' && !relativePath.startsWith('..' + path.sep) && !path.isAbsolute(relativePath);
}

/**
 * Flattens and simplifies a JSON schema to be compatible with the strict requirements
 * of Google's Generative AI API.
 */
export function flattenSchema(schema: unknown, api: string): unknown {
    if (!schema || typeof schema !== 'object') {
        return schema;
    }

    const schemaCopy: { $defs?: Record<string, unknown> } = structuredClone(schema);
    const isGoogleApi = [CHAT_COMPLETION_SOURCES.VERTEXAI, CHAT_COMPLETION_SOURCES.MAKERSUITE].includes(api);

    const definitions = schemaCopy.$defs || {};
    delete schemaCopy.$defs;

    function resolve(value: unknown, parents: string[] = []): unknown {
        if (Array.isArray(value)) {
            return value.map((item) => resolve(item, parents));
        }
        if (!isObject(value)) return value;

        // 1. Resolve $refs first
        const obj: Record<string, unknown> & { $ref?: string } = value;
        if (obj.$ref?.startsWith('#/$defs/')) {
            const defName = obj.$ref.slice(obj.$ref.lastIndexOf('/') + 1);
            if (parents.includes(defName)) return {}; // Prevent infinite recursion
            if (definitions[defName]) {
                return resolve(structuredClone(definitions[defName]), [...parents, defName]);
            }
            return {}; // Broken reference
        }

        // 2. Process the object's properties
        const result: Record<string, unknown> = {};
        for (const key in obj) {
            if (!Object.prototype.hasOwnProperty.call(obj, key)) continue;

            // For Google, filter unsupported top-level keywords
            if (isGoogleApi && ['default', 'additionalProperties', 'exclusiveMinimum', 'propertyNames'].includes(key)) {
                continue;
            }

            result[key] = resolve(obj[key], parents);
        }

        return result;
    }

    const flattenedSchema = resolve(schemaCopy);
    if (isObject(flattenedSchema)) delete flattenedSchema.$schema;
    return flattenedSchema;
}

/** Writes to a file, creating its parent directories if needed. */
export function tryWriteFileSync(filePath: string, data: string) {
    const directory = path.dirname(filePath);
    //Ensure the directory exists.
    if (!fs.existsSync(directory)) {
        fs.mkdirSync(directory, { recursive: true });
    }
    writeFileAtomicSync(filePath, data, 'utf8');
}

/** Attempts to read a file as utf8. */
export function tryReadFileSync(filePath: string): string | null {
    try {
        return safeReadFileSync(filePath);
    } catch (error) {
        console.error(`Error reading ${filePath}: ${error instanceof Error ? error.message : String(error)}`);
    }
    return null;
}

/**
 * Attempts to delete a file.
 * @returns Returns true if the file was found and deleted.
 */
export function tryDeleteFile(filePath: string): boolean {
    if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
        console.info(`Deleted file: ${filePath}`);
        return true;
    } else {
        console.error(`File not found '${filePath}'`);
        return false;
    }
}

/** Reads the first line of a file asynchronously. */
export function readFirstLine(filePath: string): Promise<string> {
    const stream = fs.createReadStream(filePath, { encoding: 'utf8' });
    const rl = readline.createInterface({ input: stream });
    return new Promise((resolve, reject) => {
        let resolved = false;
        rl.on('line', (line) => {
            resolved = true;
            rl.close();
            stream.close();
            resolve(line);
        });

        rl.on('error', (error) => {
            resolved = true;
            reject(error);
        });

        // Handle empty files
        stream.on('end', () => {
            if (!resolved) {
                resolved = true;
                resolve('');
            }
        });
    });
}

/**
 * If the file is an image, and the request's user agent matches Firefox, then the response's headers are set to invalidate the cache.
 * Without this, Firefox ignores updated images even after a refresh.
 * https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Cache-Control
 */
export function invalidateFirefoxCache(
    file: string,
    request: import('node:http').IncomingMessage,
    response: import('node:http').ServerResponse,
) {
    const mimeType = isFirefox(request) && mime.lookup(file);
    if (mimeType && mimeType.startsWith('image/')) {
        response.setHeader('Cache-Control', 'must-understand, no-store');
    }
}

/**
 * Makes a function that runs the tasks it is given for a key one at a time, in the order in which it got them. The
 * tasks of different keys do not wait for each other.
 * @returns Runs a task once the ones before it for that
 * key are done, and gives what it gives. A task that throws does not hold up the ones after it.
 */
export function createTurns(): <T>(key: string, task: () => T | Promise<T>) => Promise<T> {
    /** The end of the last task of each key that has one under way */
    const lastOfKeys: Map<string, Promise<void>> = new Map();
    return async (key, task) => {
        const earlier = lastOfKeys.get(key);
        let done = () => {};

        const mine: Promise<void> = new Promise((resolve) => {
            done = () => resolve();
        });
        lastOfKeys.set(key, mine);
        await earlier;
        try {
            return await task();
        } finally {
            done();
            if (lastOfKeys.get(key) === mine) {
                lastOfKeys.delete(key);
            }
        }
    };
}
