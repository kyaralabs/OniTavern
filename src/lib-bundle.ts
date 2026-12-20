import crypto from 'node:crypto';
import fs from 'node:fs';
import type { IncomingMessage } from 'node:http';
import path from 'node:path';
import util from 'node:util';
import zlib from 'node:zlib';
import * as esbuild from 'esbuild';
import Negotiator from 'negotiator';
import { serverDirectory } from './server-directory.ts';
import { color } from './util.ts';

const gzip = util.promisify(zlib.gzip);
const brotliCompress = util.promisify(zlib.brotliCompress);

type LibBundleEncoding = 'br' | 'gzip' | 'identity';

/** Prefer Brotli, then gzip, when the client gives encodings equal weight. */
export function libBundleEncoding(request: IncomingMessage): LibBundleEncoding {
    // Negotiator 1.x accepts a second argument that @types/negotiator omits.
    const negotiator: {
        encoding(available: LibBundleEncoding[], preferred: LibBundleEncoding[]): string | undefined;
    } = new Negotiator(request);
    const encoding = negotiator.encoding(['br', 'gzip', 'identity'], ['br', 'gzip']);
    return encoding === 'br' || encoding === 'gzip' ? encoding : 'identity';
}

/**
 * The bundle, in the encodings the server sends it in. Compressing it takes longer than a request should at these
 * qualities, so each encoding is compressed once, in the background, as soon as the bundle is built. The result is
 * smaller than what the compression middleware would send, and costs no CPU per request.
 */
class LibBundle {
    readonly #hash: string;
    readonly #encoded: Record<LibBundleEncoding, Promise<Buffer>>;

    constructor(code: Buffer) {
        this.#hash = crypto.createHash('sha256').update(code).digest('base64url').slice(0, 27);
        this.#encoded = {
            br: brotliCompress(code, {
                params: {
                    [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
                    [zlib.constants.BROTLI_PARAM_QUALITY]: 9,
                    [zlib.constants.BROTLI_PARAM_SIZE_HINT]: code.length,
                },
            }),
            gzip: gzip(code, { level: zlib.constants.Z_BEST_COMPRESSION }),
            identity: Promise.resolve(code),
        };
        // A failure is reported to the request that awaits it, not as an unhandled rejection.
        Object.values(this.#encoded).forEach((promise) => promise.catch(() => {}));
    }

    /** The bundle in an encoding, and its ETag. */
    async get(encoding: LibBundleEncoding): Promise<{ body: Buffer; etag: string }> {
        const body = await this.#encoded[encoding];
        // Each encoding is a different representation, so it needs its own strong ETag.
        return { body, etag: `"${this.#hash}-${encoding}"` };
    }
}

export type { LibBundle };

/**
 * Bundles `public/lib.js`, the npm libraries that the browser code imports from `/lib.js`, into one ES module.
 * esbuild does it in a fraction of a second, so the server builds it in memory at each start: there is no cache
 * and no output file that could fall out of step with the installed packages.
 * @throws {Error} If the bundle cannot be built
 */
export async function buildLibBundle(): Promise<LibBundle> {
    try {
        const result = await esbuild.build({
            entryPoints: [path.join(serverDirectory, 'public', 'lib.js')],
            bundle: true,
            format: 'esm',
            platform: 'browser',
            supported: { 'logical-assignment': false },
            // No `target`: esbuild keeps the syntax of the libraries as published, as webpack did. A browser target
            // would rewrite some of it (optional chaining, Unicode property escapes in regexes). The syntax the
            // bundle may use is checked by tests/unit/lib-bundle.test.js.
            minify: true,
            // Handlebars loads source-map only when no AMD loader is present. Webpack always provided one, so the
            // bundle never had source-map: leaving it out keeps Handlebars on the code path it has always used.
            external: ['source-map'],
            // As webpack did. esbuild's default, ASCII, escapes the many non-ASCII characters in the libraries
            // and makes the bundle 10% bigger.
            charset: 'utf8',
            write: false,
            logLevel: 'warning',
        });
        return new LibBundle(Buffer.from(result.outputFiles[0].contents));
    } catch (error) {
        // esbuild has printed the errors of a failed build. Other failures, such as a missing esbuild binary, it has not.
        const details = typeof error === 'object' && error !== null ? error : {};
        const reason =
            'errors' in details && Array.isArray(details.errors)
                ? 'See the errors above.'
                : String('message' in details ? (details.message ?? error) : error);
        throw new Error(`Could not bundle the frontend libraries (public/lib.js). ${reason}`, { cause: error });
    } finally {
        // The esbuild service is a child process; nothing else needs it.
        await esbuild.stop();
    }
}

/** Removes the cache that the webpack build of `/lib.js` kept in `<dataRoot>/_webpack`. Nothing uses it any more. */
export function removeWebpackCache(dataRoot: string) {
    const cachePath = path.join(dataRoot, '_webpack');
    try {
        // lstat, so that a link is removed too, even one whose target is gone.
        if (!fs.lstatSync(cachePath, { throwIfNoEntry: false })) {
            return;
        }
        fs.rmSync(cachePath, { recursive: true, force: true });
        console.log(`Removed the old frontend library cache: ${color.green(cachePath)}`);
    } catch (error) {
        console.warn(color.yellow(`Could not remove the old frontend library cache at ${cachePath}.`), error);
    }
}
