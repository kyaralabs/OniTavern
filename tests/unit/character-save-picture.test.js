/**
 * Starts the real server on a copy of the golden user data folder and checks which stored pictures a save of the
 * card leaves as they are, and which it encodes again.
 *
 * A save encodes the picture of a card again, unless the image library refuses the file: then the file is kept
 * whole, and only the card in it is replaced. That is how an animated PNG keeps its frames (`Flick.png`, in the
 * golden data test), and it holds for every other file the library refuses. An image library that reads more
 * files must not start to encode these again: what they hold besides the pixels would be lost.
 *
 * And a save that encodes the picture repairs picture data that is damaged but can be read, so a save must not
 * skip such a picture.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import extract from 'png-chunks-extract';
import PNGtext from 'png-chunk-text';

import encode from '../../src/png/encode.js';
import { ApiClient, createDataRoot, REPO_ROOT, startServer } from '../util/test-server.js';

const TEMPLATE = path.join(REPO_ROOT, 'tests', 'fixtures', 'golden-data', 'default-user');

/** @typedef {{ name: string, data: Uint8Array }} Chunk */

/**
 * @param {Chunk} chunk PNG chunk
 * @returns {boolean} Whether the chunk holds a character card
 */
const isCard = (chunk) =>
    chunk.name === 'tEXt' &&
    ['chara', 'ccv3'].includes(Buffer.from(chunk.data).toString('latin1').split('\0')[0].toLowerCase());

/**
 * @param {string} file Path of a PNG
 * @returns {string[]} Every chunk of the file but the card, with its bytes
 */
const readAllButCard = (file) =>
    extract(new Uint8Array(fs.readFileSync(file)))
        .filter((chunk) => !isCard(chunk))
        .map((chunk) => `${chunk.name} ${Buffer.from(chunk.data).toString('hex')}`);

describe('the stored picture of a saved card', () => {
    /** @type {string} */
    let dataRoot;
    /** @type {string} */
    let charactersDir;
    /** @type {Awaited<ReturnType<typeof startServer>>} */
    let server;
    /** @type {ApiClient} */
    let api;

    beforeAll(async () => {
        dataRoot = createDataRoot({ userTemplate: TEMPLATE });
        charactersDir = path.join(dataRoot, 'default-user', 'characters');
        server = await startServer({ dataRoot });
        api = await new ApiClient(server.url).init();
    }, 60_000);

    afterAll(async () => {
        await server?.stop();
        if (dataRoot) {
            fs.rmSync(dataRoot, { recursive: true, force: true });
        }
    });

    // Each is Nell's picture, which has a gamma, an EXIF rotation and generation parameters to lose, with one more
    // chunk that makes the image library refuse the file. Browsers show all three.
    test.each([
        [
            'an international text chunk that is cut short',
            'CutShort',
            /** @param {Chunk[]} chunks */
            (chunks) => chunks.splice(1, 0, { name: 'iTXt', data: Buffer.from('no separator here') }),
        ],
        [
            'a text chunk whose keyword is too long',
            'LongKeyword',
            /** @param {Chunk[]} chunks */
            (chunks) => chunks.splice(1, 0, { name: 'tEXt', data: Buffer.from(`${'k'.repeat(80)}\0value`, 'latin1') }),
        ],
        [
            'more than a megabyte of text before the picture data',
            'LongText',
            /** @param {Chunk[]} chunks */
            (chunks) =>
                chunks.splice(
                    chunks.findIndex((chunk) => chunk.name === 'IDAT'),
                    0,
                    PNGtext.encode('workflow', 'w'.repeat(1.5 * 1024 * 1024)),
                ),
        ],
    ])('a save keeps a still picture with %s as it is', async (_what, name, addChunk) => {
        const chunks = extract(new Uint8Array(fs.readFileSync(path.join(TEMPLATE, 'characters', 'Nell.png'))));
        addChunk(chunks);
        const cardPath = path.join(charactersDir, `${name}.png`);
        fs.writeFileSync(cardPath, Buffer.from(encode(chunks)));
        const before = readAllButCard(cardPath);

        const response = await api.post('/api/characters/edit', { ch_name: name, avatar_url: `${name}.png` });

        expect(response.status).toBe(200);
        expect((await api.postJson('/api/characters/get', { avatar_url: `${name}.png` })).name).toBe(name);
        expect(readAllButCard(cardPath)).toEqual(before);
    });

    test('a save encodes a picture again when its data is damaged, and so repairs it', async () => {
        // Wren's picture, with a wrong checksum at the end of its compressed data. The image library reads it all
        // the same; a browser may not.
        const chunks = extract(new Uint8Array(fs.readFileSync(path.join(TEMPLATE, 'characters', 'Wren.png'))));
        const pictureData = (/** @type {Chunk[]} */ all) =>
            Buffer.concat(all.filter((chunk) => chunk.name === 'IDAT').map((chunk) => chunk.data));
        const damaged = chunks.findLast((chunk) => chunk.name === 'IDAT')?.data;
        damaged?.fill(0, damaged.length - 4);
        expect(() => zlib.inflateSync(pictureData(chunks))).toThrow('incorrect data check');
        const cardPath = path.join(charactersDir, 'Damaged.png');
        fs.writeFileSync(cardPath, Buffer.from(encode(chunks)));

        const response = await api.post('/api/characters/edit', { ch_name: 'Damaged', avatar_url: 'Damaged.png' });

        expect(response.status).toBe(200);
        expect((await api.postJson('/api/characters/get', { avatar_url: 'Damaged.png' })).name).toBe('Damaged');
        // Eight rows of a filter byte and eight RGBA pixels, with a right checksum now.
        const saved = extract(new Uint8Array(fs.readFileSync(cardPath)));
        expect(zlib.inflateSync(pictureData(saved))).toHaveLength(8 * (1 + 4 * 8));
    });

    test('a save fails, and leaves the file, when the kept file has a card with a zero byte in its text', async () => {
        // One pixel in a row whose filter does not exist, which the image library refuses. A text with a zero
        // byte is not valid: the image library drops it from a picture that it reads, and a save cannot replace
        // it in a file that is kept whole.
        const cardPath = path.join(charactersDir, 'Odd.png');
        const file = Buffer.from(
            encode([
                { name: 'IHDR', data: Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]) },
                { name: 'IDAT', data: zlib.deflateSync(Buffer.from([5, 10, 20, 30, 255])) },
                { name: 'tEXt', data: Buffer.from('chara\0one\0two') },
                { name: 'IEND', data: Buffer.alloc(0) },
            ]),
        );
        fs.writeFileSync(cardPath, file);

        const response = await api.post('/api/characters/edit', { ch_name: 'Odd', avatar_url: 'Odd.png' });

        expect(response.status).toBe(500);
        expect(fs.readFileSync(cardPath)).toEqual(file);
    });

    test('a save gives the default picture to a character whose stored picture is missing', async () => {
        const response = await api.post('/api/characters/edit', { ch_name: 'Ghost', avatar_url: 'Ghost.png' });

        expect(response.status).toBe(200);
        expect((await api.postJson('/api/characters/get', { avatar_url: 'Ghost.png' })).name).toBe('Ghost');
        const chunks = (/** @type {string} */ file) => readAllButCard(file);
        expect(chunks(path.join(charactersDir, 'Ghost.png'))).toEqual(
            chunks(path.join(REPO_ROOT, 'public', 'img', 'ai4.png')),
        );
    });
});
