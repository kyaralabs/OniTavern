/**
 * Starts the real server and checks where `/api/images/upload` keeps a file sent with no name: under the time,
 * and never in place of another file, even when uploads arrive in the same millisecond.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import sharp from 'sharp';

import { ApiClient, createDataRoot, REPO_ROOT, startServer } from '../util/test-server.js';

const TEMPLATE = path.join(REPO_ROOT, 'tests', 'fixtures', 'golden-data', 'default-user');

describe('an upload with no name', () => {
    /** @type {string} */
    let dataRoot;
    /** @type {string} */
    let userDir;
    /** @type {Awaited<ReturnType<typeof startServer>>} */
    let server;
    /** @type {ApiClient} */
    let api;
    /** @type {Buffer[]} */
    let pictures;

    beforeAll(async () => {
        dataRoot = createDataRoot({ userTemplate: TEMPLATE });
        userDir = path.join(dataRoot, 'default-user');
        server = await startServer({ dataRoot });
        api = await new ApiClient(server.url).init();
        pictures = await Promise.all(
            Array.from({ length: 8 }, (_, n) =>
                sharp({ create: { width: 8 + n, height: 8, channels: 3, background: { r: 30 * n, g: 0, b: 0 } } })
                    .png()
                    .toBuffer(),
            ),
        );
    }, 60_000);

    afterAll(async () => {
        await server?.stop();
        if (dataRoot) {
            fs.rmSync(dataRoot, { recursive: true, force: true });
        }
    });

    /**
     * @param {Buffer} picture File to send
     * @param {string} folder Folder of a character, or empty for none
     * @returns {Promise<string>} The path that the server answers
     */
    async function upload(picture, folder) {
        const { path: kept } = await api.postJson('/api/images/upload', {
            image: picture.toString('base64'),
            format: 'png',
            ch_name: folder,
        });
        return kept;
    }

    /**
     * @param {string} kept Path that the server answered
     * @returns {Buffer} The file at that path
     */
    const read = (kept) => fs.readFileSync(path.join(userDir, kept));

    test('is kept under the time, at the path the server answers', async () => {
        const before = Date.now();
        const kept = await upload(pictures[0], 'Mira');
        const time = Number(kept.match(/^\/user\/images\/Mira\/(\d+)\.png$/)?.[1]);
        expect(time).toBeGreaterThanOrEqual(before);
        expect(time).toBeLessThanOrEqual(Date.now());
        expect(read(kept)).toEqual(pictures[0]);
    });

    test('the returned URL opens and deletes a picture even when the name contains # and %', async () => {
        const url = await upload(pictures[0], 'Mira #1 100%');
        expect(url).toContain('/Mira %231 100%25/');
        const response = await fetch(server.url + url, { headers: { Cookie: api.cookie } });
        expect(Buffer.from(await response.arrayBuffer())).toEqual(pictures[0]);
        expect((await api.post('/api/images/delete', { path: url })).status).toBe(200);
        expect(fs.existsSync(path.join(userDir, decodeURIComponent(url)))).toBe(false);
    });

    test('takes a later time than a file that has the time already', async () => {
        const folder = path.join(userDir, 'user', 'images', 'Taken');
        fs.mkdirSync(folder, { recursive: true });
        const start = Date.now();
        const taken = Array.from({ length: 3000 }, (_, i) => `${start + i}.png`);
        for (const name of taken) {
            fs.writeFileSync(path.join(folder, name), name);
        }

        const kept = await upload(pictures[1], 'Taken');
        expect(taken).not.toContain(path.basename(kept));
        expect(read(kept)).toEqual(pictures[1]);
        for (const name of taken) {
            expect(fs.readFileSync(path.join(folder, name), 'utf8')).toBe(name);
        }
    });

    test('sent together, each is kept apart', async () => {
        for (let round = 0; round < 5; round++) {
            const paths = await Promise.all(pictures.map((picture) => upload(picture, 'Blue sky')));
            expect(new Set(paths).size).toBe(pictures.length);
            paths.forEach((kept, i) => expect(read(kept)).toEqual(pictures[i]));
        }
    });
});
