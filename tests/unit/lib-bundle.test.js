/**
 * The bundle of npm libraries that the server builds from public/lib.js and serves as /lib.js (src/lib-bundle.js).
 * What the libraries do in the browser is tested in tests/in-page/lib.e2e.js.
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import * as acorn from 'acorn';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { buildLibBundle, removeWebpackCache } from '../../src/lib-bundle.js';
import { createDataRoot, startServer } from '../util/test-server.js';

/**
 * Lists the syntax in a script that is newer than what the bundle has always used. Each of these would stop the
 * app from loading in browsers that load it today, so a dependency or bundler change that brings one in must be a
 * decision, not an accident. The bundle already uses, and may keep using: classes with instance fields, async
 * functions, object spread and rest, `**`, optional catch binding, `?.`, `??`, and regexes with the s, u and y
 * flags and Unicode property escapes. Together they need Chrome 80, Firefox 78 or Safari 14.
 * @param {string} code
 * @returns {string[]} The newer features found, with a count
 */
function findNewerSyntax(code) {
    /** @type {Record<string, number>} */
    const found = {};
    /** @param {string} feature */
    const add = (feature) => (found[feature] = (found[feature] ?? 0) + 1);
    const ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'module' });

    /**
     * @param {any} node
     * @param {number} functionDepth
     */
    const visit = (node, functionDepth) => {
        switch (node.type) {
            case 'AssignmentExpression':
                if (['??=', '||=', '&&='].includes(node.operator)) add(`logical assignment ${node.operator}`);
                break;
            case 'PrivateIdentifier':
                add('private class member #name');
                break;
            case 'PropertyDefinition':
                if (node.static) add('static class field');
                break;
            case 'StaticBlock':
                add('class static block');
                break;
            case 'AwaitExpression':
            case 'ForOfStatement':
                if (functionDepth === 0 && (node.type === 'AwaitExpression' || node.await)) add('top-level await');
                if (node.type === 'ForOfStatement' && node.await) add('for await');
                break;
            case 'Literal':
                if (node.bigint) add('BigInt literal');
                if (typeof node.raw === 'string' && /^[\d.]+_|\d_\d/.test(node.raw) && typeof node.value === 'number')
                    add('numeric separator');
                if (node.regex) {
                    if (/\(\?<[=!]/.test(node.regex.pattern)) add('regex lookbehind');
                    if (/\(\?<[^=!]/.test(node.regex.pattern)) add('regex named group');
                    for (const flag of node.regex.flags) if ('dv'.includes(flag)) add(`regex flag ${flag}`);
                }
                break;
            case 'MetaProperty':
                if (node.meta.name === 'import') add('import.meta');
                break;
            case 'ImportExpression':
                add('dynamic import()');
                break;
        }
        const isFunction = /Function/.test(node.type) || node.type === 'StaticBlock';
        if (isFunction && node.async && node.generator) add('async generator');
        for (const value of Object.values(node)) {
            for (const child of Array.isArray(value) ? value : [value]) {
                if (child && typeof child.type === 'string') visit(child, functionDepth + (isFunction ? 1 : 0));
            }
        }
    };
    visit(ast, 0);
    return Object.entries(found).map(([feature, count]) => `${feature} (${count})`);
}

describe('buildLibBundle', () => {
    /** @type {import('../../src/lib-bundle.js').LibBundle} */
    let bundle;
    /** @type {string} */
    let code;

    beforeAll(async () => {
        bundle = await buildLibBundle();
        code = bundle.code.toString('utf8');
    });

    test('uses no syntax newer than the bundle always has', () => {
        expect(findNewerSyntax(code)).toEqual([]);
    });

    test('notices newer syntax', () => {
        // Checks the check: a feature from each kind of node it looks at.
        expect(
            findNewerSyntax(
                'a ??= 1; class A { static b = 1; #c; static {} } await 0; const r = /(?<=x)(?<n>y)/d; 1_000; 1n;',
            ),
        ).toEqual([
            'logical assignment ??= (1)',
            'static class field (1)',
            'private class member #name (1)',
            'class static block (1)',
            'top-level await (1)',
            'regex lookbehind (1)',
            'regex named group (1)',
            'regex flag d (1)',
            'numeric separator (1)',
            'BigInt literal (1)',
        ]);
    });

    test('is an ES module with every library', () => {
        expect(code).toMatch(/export\s*\{[^}]*\bas default\b/);
        // A library that esbuild could not resolve would be imported at run time instead.
        expect(code).not.toMatch(/^import\b|[;}]import\s*["{*]/m);
    });

    test('leaves source-map out, as webpack did', () => {
        expect(code).not.toContain('SourceMapGenerator');
    });
});

describe('removeWebpackCache', () => {
    /** @type {string} */
    let root;

    beforeAll(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'onitavern-webpack-cache-'));
    });

    afterAll(() => {
        fs.rmSync(root, { recursive: true, force: true });
    });

    test('removes the cache folder', () => {
        const dataRoot = path.join(root, 'folder');
        fs.mkdirSync(path.join(dataRoot, '_webpack', 'ddf185cede8bf412', 'output'), { recursive: true });
        fs.writeFileSync(path.join(dataRoot, '_webpack', 'ddf185cede8bf412', 'output', 'lib.js'), '');
        fs.mkdirSync(path.join(dataRoot, 'default-user'));

        removeWebpackCache(dataRoot);

        expect(fs.readdirSync(dataRoot)).toEqual(['default-user']);
    });

    test('removes a link to the cache, not what it links to', () => {
        const dataRoot = path.join(root, 'link');
        const target = path.join(root, 'shared-cache');
        fs.mkdirSync(dataRoot);
        fs.mkdirSync(target);
        fs.writeFileSync(path.join(target, 'kept'), '');
        fs.symlinkSync(target, path.join(dataRoot, '_webpack'), 'junction');

        removeWebpackCache(dataRoot);

        expect(fs.readdirSync(dataRoot)).toEqual([]);
        expect(fs.readdirSync(target)).toEqual(['kept']);
    });

    test('does nothing when there is no cache', () => {
        const dataRoot = path.join(root, 'none');
        fs.mkdirSync(dataRoot);

        expect(() => removeWebpackCache(dataRoot)).not.toThrow();
        expect(fs.readdirSync(dataRoot)).toEqual([]);
    });
});

describe('GET /lib.js', () => {
    /** @type {string} */
    let dataRoot;
    /** @type {Awaited<ReturnType<typeof startServer>>} */
    let server;

    beforeAll(async () => {
        dataRoot = createDataRoot();
        // Left by the webpack build of an earlier version.
        fs.mkdirSync(path.join(dataRoot, '_webpack', 'ddf185cede8bf412', 'cache'), { recursive: true });
        server = await startServer({ dataRoot });
    }, 60_000);

    afterAll(async () => {
        await server?.stop();
        fs.rmSync(dataRoot, { recursive: true, force: true });
    });

    /**
     * A GET request with exactly these headers: fetch would add its own Accept-Encoding and decode the body.
     * @param {Record<string, string>} headers
     * @returns {Promise<{ status: number, headers: http.IncomingHttpHeaders, body: Buffer }>}
     */
    const get = (headers) =>
        new Promise((resolve, reject) => {
            http.get(`${server.url}/lib.js`, { headers }, (response) => {
                /** @type {Buffer[]} */
                const chunks = [];
                response.on('data', (chunk) => chunks.push(chunk));
                response.on('end', () =>
                    resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }),
                );
                response.on('error', reject);
            }).on('error', reject);
        });

    test('removes the webpack cache at startup', () => {
        expect(fs.existsSync(path.join(dataRoot, '_webpack'))).toBe(false);
    });

    test('sends the bundle, compressed as the browser accepts', async () => {
        const plain = await get({ 'Accept-Encoding': 'identity' });
        const gzip = await get({ 'Accept-Encoding': 'gzip, deflate' });
        const br = await get({ 'Accept-Encoding': 'gzip, deflate, br, zstd' });

        for (const response of [plain, gzip, br]) {
            expect(response.status).toBe(200);
            expect(response.headers['content-type']).toBe('application/javascript; charset=utf-8');
            // With CORS on, as by default, the answer depends on the origin too.
            expect(response.headers.vary).toBe('Origin, Accept-Encoding');
        }
        expect(plain.headers['content-encoding']).toBeUndefined();
        expect(gzip.headers['content-encoding']).toBe('gzip');
        expect(br.headers['content-encoding']).toBe('br');
        // The bundle, not the source of public/lib.js that the static files hold under the same name.
        expect(plain.body.toString('utf8')).not.toContain("from 'lodash'");
        expect(zlib.gunzipSync(gzip.body).equals(plain.body)).toBe(true);
        expect(zlib.brotliDecompressSync(br.body).equals(plain.body)).toBe(true);
        // Each encoding is a different representation, with its own ETag.
        expect(new Set([plain, gzip, br].map((response) => response.headers.etag)).size).toBe(3);
    });

    test("follows the browser's preference between encodings", async () => {
        const preferGzip = await get({ 'Accept-Encoding': 'gzip;q=1, br;q=0.1' });
        const noBrotli = await get({ 'Accept-Encoding': 'br;q=0, gzip' });

        expect(preferGzip.headers['content-encoding']).toBe('gzip');
        expect(noBrotli.headers['content-encoding']).toBe('gzip');
    });

    test('answers 304 to a browser that has it', async () => {
        const first = await get({ 'Accept-Encoding': 'gzip' });
        const second = await get({ 'Accept-Encoding': 'gzip', 'If-None-Match': String(first.headers.etag) });

        expect(second.status).toBe(304);
        expect(second.body.length).toBe(0);
        // A cache keeps the answer for each origin and encoding, the 304 included.
        expect(second.headers.vary).toBe('Origin, Accept-Encoding');
    });
});
