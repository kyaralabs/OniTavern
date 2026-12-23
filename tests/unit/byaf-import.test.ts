import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { ByafParser } from '../../src/byaf.ts';

// The parser reads the default avatar from a repo-root-relative path
const originalCwd = process.cwd();
beforeAll(() => process.chdir(path.resolve(import.meta.dirname, '..', '..')));
afterAll(() => process.chdir(originalCwd));

describe('BYAF import buffer handling', () => {
    const archive = fs.readFileSync(path.join(import.meta.dirname, '../fixtures/golden-data/imports/Pip.byaf'));
    // Simulate a pooled buffer with unrelated bytes before and after the archive.
    const backing = Buffer.alloc(archive.length + 8192, 0xff);
    archive.copy(backing, 4096);

    test('parses only the bytes in the supplied view', async () => {
        const view = backing.subarray(4096, 4096 + archive.length);
        const result = await new ByafParser(view).parse();
        expect(result.card.data.name).toBe('Pip');
    });

    test('rejects the oversized backing buffer', async () => {
        await expect(new ByafParser(backing).parse()).rejects.toThrow();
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
