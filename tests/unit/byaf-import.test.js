import path from 'node:path';
import process from 'node:process';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { ZipArchive } from 'archiver';

import { ByafParser } from '../../src/byaf.ts';
import { getArrayBufferSlice } from '../../src/util.ts';

// The parser reads the default avatar from a repo-root-relative path
const originalCwd = process.cwd();
beforeAll(() => process.chdir(path.resolve(import.meta.dirname, '..', '..')));
afterAll(() => process.chdir(originalCwd));

/**
 * Builds a minimal valid BYAF archive in memory.
 * @returns {Promise<Buffer>} Zipped BYAF bytes
 */
function buildByafArchive() {
    return new Promise((resolve, reject) => {
        const archive = new ZipArchive({ zlib: { level: 9 } });
        const chunks = [];
        archive.on('data', (chunk) => chunks.push(chunk));
        archive.on('error', reject);
        archive.on('end', () => resolve(Buffer.concat(chunks)));

        archive.append(
            JSON.stringify({
                characters: ['characters/character.json'],
                scenarios: ['scenarios/scenario.json'],
            }),
            { name: 'manifest.json' },
        );
        archive.append(
            JSON.stringify({
                name: 'Byaf Test Character',
                persona: 'A test persona.',
                images: [{ path: 'images/icon.png', label: '' }],
            }),
            { name: 'characters/character.json' },
        );
        const pngPixel = Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
            'base64',
        );
        archive.append(pngPixel, { name: 'characters/images/icon.png' });
        archive.append(
            JSON.stringify({
                name: 'Test Scenario',
                messages: [],
            }),
            { name: 'scenarios/scenario.json' },
        );
        archive.finalize();
    });
}

describe('BYAF import buffer handling', () => {
    /** @type {Buffer} */
    let zipBuffer;
    /** @type {Buffer} */
    let pooledView;

    beforeAll(async () => {
        zipBuffer = await buildByafArchive();
        // Simulate Node's buffer pooling: the archive bytes sit at an offset inside
        // a larger backing buffer surrounded by unrelated bytes.
        const backing = Buffer.alloc(zipBuffer.length + 8192, 0xff);
        zipBuffer.copy(backing, 4096);
        pooledView = backing.subarray(4096, 4096 + zipBuffer.length);
    });

    test('parses a real BYAF archive from an exact ArrayBuffer slice of a pooled view', async () => {
        const exact = getArrayBufferSlice(/** @type {Uint8Array<ArrayBuffer>} */ (pooledView));
        expect(exact.byteLength).toBe(zipBuffer.length);

        const parser = new ByafParser(exact);
        const result = await parser.parse();
        expect(result.card?.data?.name).toBe('Byaf Test Character');
    });

    test('the raw oversized backing buffer is not parseable, which is why callers must slice', async () => {
        const parser = new ByafParser(pooledView.buffer);
        await expect(parser.parse()).rejects.toThrow();
    });
});

test('imports a BYAF chat with only character replies and dates its greeting from the first output', () => {
    const createdAt = '2025-01-01T10:00:05.000Z';
    const chat = ByafParser.getChatFromScenario(
        {
            firstMessages: [{ text: 'Fish?' }],
            messages: [{ type: 'ai', outputs: [{ createdAt, activeTimestamp: createdAt, text: 'No fish.' }] }],
        },
        'Ivy',
        'Pip',
        [],
    );

    const [, greeting, reply] = chat.split('\n').map((line) => JSON.parse(line));
    expect(greeting).toMatchObject({ mes: 'Fish?', send_date: createdAt });
    expect(reply).toMatchObject({ mes: 'No fish.', is_user: false, send_date: createdAt });
});

test.each([
    ['2025-01-01T11:00:00.123456+01:00', '2025-01-01T11:00:00.123456+01:00'],
    ['1735725600000', 1735725600000],
    [' 1735725600000.5 ', 1735725600000.5],
    [0, 0],
    [' ', null],
    ['2025-02-30T10:00:00Z', null],
    [1e20, null],
])('imports BYAF creation date %j consistently for the greeting and both speakers', (createdAt, expected) => {
    const chat = ByafParser.getChatFromScenario(
        {
            firstMessages: [{ text: 'Fish?' }],
            messages: [
                { type: 'human', createdAt, text: 'No fish.' },
                { type: 'ai', outputs: [{ createdAt, activeTimestamp: '2025-01-01T10:00:30Z', text: 'Oh.' }] },
            ],
        },
        'Ivy',
        'Pip',
        [],
    );

    const dates = chat
        .split('\n')
        .slice(1)
        .map((line) => JSON.parse(line).send_date);
    expect(dates).toEqual([expected, expected, expected]);
});
