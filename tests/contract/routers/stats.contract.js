import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';

import { GOLDEN } from '../util/fixtures.js';
import { usePair } from '../util/pair.js';

describe('chat statistics', () => {
    const servers = usePair({ userTemplate: GOLDEN, config: { enableUserAccounts: true } });
    const get = { path: '/api/stats/get', json: {} };
    const update = '/api/stats/update';
    const recreate = { path: '/api/stats/recreate', json: {} };
    // The first user message in Mira's chat says "June 1, 2025 6:31pm". Both servers run in UTC.
    const firstChat = Date.parse('2025-06-01T18:31:00Z');

    async function login(handle = 'default-user') {
        const visitor = await servers.open();
        await visitor.same({ path: '/api/users/login', json: { handle } }, 200);
        return visitor;
    }

    test('each user has separate counts and the server sets the timestamp', async () => {
        const admin = await login();
        const original = (await admin.same(get, 200)).json;
        expect(original['Mira.png'].date_first_chat).toBe(firstChat);

        await admin.same({ path: '/api/users/create', json: { handle: 'ann', name: 'Ann' } }, 200);
        const ann = await login('ann');
        expect((await ann.same(get, 200)).json).toEqual({});
        await ann.same(recreate, 200);
        expect((await ann.same(get, 200)).json['Mira.png']).toBeUndefined();

        const counts = { 'Mira.png': { user_msg_count: 7, user_word_count: 35 } };
        const saved = await ann.same({ path: update, json: { ...counts, timestamp: 1 } }, 200);
        expect(saved.text).toBe('OK');
        expect((await ann.same(get, 200)).json).toEqual({ ...counts, timestamp: '<now:ms>' });
        expect((await admin.same(get, 200)).json).toEqual(original);

        await ann.same({ path: update, json: [1, 2], schemaIssue: 'body (expected object)' }, 200);
        const { reference, candidate } = await ann.send(get);
        expect(reference.description.body?.json).toEqual([1, 2]);
        expect(candidate.description.body?.json).toEqual({ ...counts, timestamp: '<now:ms>' });
        await ann.same({ method: 'POST', path: update }, 200);
        expect((await ann.same(get, 200)).json).toEqual({ timestamp: '<now:ms>' });
    });

    test('rebuilding from the chats updates the counts in memory and on disk', async () => {
        const visitor = await login();
        const message = JSON.stringify({ is_user: true, mes: 'Good evening, Bram!', send_date: 1677664860000 });
        const modified = new Date('2024-06-11T12:00:00Z');
        servers.pair.eachSide(({ userDirectory }) => {
            const file = path.join(userDirectory, 'chats/Bram/visit.jsonl');
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, message);
            fs.utimesSync(file, modified, modified);
        });

        expect((await visitor.same(recreate, 200)).text).toBe('OK');
        const rebuilt = await visitor.same(get, 200);
        expect(rebuilt.json['Mira.png'].date_first_chat).toBe(firstChat);
        expect(rebuilt.json['Bram.png']).toMatchObject({
            user_msg_count: 1,
            user_word_count: 3,
            chat_size: Buffer.byteLength(message),
            date_last_chat: modified.getTime(),
        });
        const file = path.join(servers.pair.candidate.userDirectory, 'stats.json');
        expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(JSON.parse(rebuilt.raw.body.toString()));
    });

    test('a failed rebuild keeps the previous counts', async () => {
        const visitor = await login();
        const before = (await visitor.same(get, 200)).json;
        servers.pair.eachSide(({ userDirectory }) =>
            fs.renameSync(path.join(userDirectory, 'characters'), path.join(userDirectory, 'kept')),
        );
        try {
            expect((await visitor.same(recreate, 500)).text).toBe('Internal Server Error');
            expect((await visitor.same(get, 200)).json).toEqual(before);
        } finally {
            servers.pair.eachSide(({ userDirectory }) =>
                fs.renameSync(path.join(userDirectory, 'kept'), path.join(userDirectory, 'characters')),
            );
        }
    });
});
