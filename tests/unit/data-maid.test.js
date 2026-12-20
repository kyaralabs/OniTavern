import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';

import { ApiClient, createDataRoot, startServer } from '../util/test-server.js';

const root = createDataRoot();
const user = path.join(root, 'default-user');
const first = path.join(user, 'user/files/first.txt');
const last = path.join(user, 'user/files/last.txt');
const chat = path.join(user, 'chats/Mira/notes.jsonl');
/** @type {Awaited<ReturnType<typeof startServer>>} */
let server;
/** @type {ApiClient} */
let api;

beforeAll(async () => {
    server = await startServer({ dataRoot: root });
    api = await new ApiClient(server.url).init();
    fs.mkdirSync(path.dirname(chat), { recursive: true });
}, 30_000);

afterAll(async () => {
    await server?.stop();
    fs.rmSync(root, { recursive: true, force: true });
});

test.for(['replaced', 'edited', 'attached', 'attached in an unreadable chat folder'])(
    'Data Maid keeps the whole batch when the last file was %s',
    async (change, { onTestFinished }) => {
        fs.rmSync(chat, { force: true });
        fs.writeFileSync(first, 'Keep me');
        fs.writeFileSync(last, 'Original');
        fs.utimesSync(last, 1700000000, 1700000000);
        const { token, report } = await api.postJson('/api/data-maid/report');
        const hashes = [first, last].map(
            (file) => report.files.find((entry) => entry.name === path.basename(file)).hash,
        );

        if (change === 'replaced') {
            fs.unlinkSync(last);
            fs.writeFileSync(last, 'New');
            fs.utimesSync(last, 1700000000, 1700000000);
        } else if (change === 'edited') {
            fs.writeFileSync(last, 'Modified');
        } else {
            fs.writeFileSync(chat, JSON.stringify({ extra: { files: [{ url: 'user/files/last.txt' }] } }));
            if (change === 'attached in an unreadable chat folder') {
                const chats = path.join(user, 'chats');
                fs.renameSync(chats, chats + '.offline');
                onTestFinished(() => fs.renameSync(chats + '.offline', chats));
            }
        }
        const current = fs.readFileSync(last);
        const reply = await api.post('/api/data-maid/delete', { token, hashes });
        expect(reply.status).toBe(409);
        expect(fs.readFileSync(first, 'utf8')).toBe('Keep me');
        expect(fs.readFileSync(last)).toEqual(current);
    },
);

test('Data Maid protects numeric group chat IDs during the scan and again before deletion', async () => {
    const directory = path.join(user, 'group chats');
    const contents = JSON.stringify({ mes: 'Keep this conversation' });
    for (const id of [0, 12, 13, 14]) {
        fs.writeFileSync(path.join(directory, `${id}.jsonl`), contents);
    }
    const group = { id: 'legacy', chat_id: 0, chats: [12] };
    await api.postJson('/api/groups/edit', group);
    const { token, report } = await api.postJson('/api/data-maid/report');
    /** @type {import('../../src/endpoints/data-maid.ts').DataMaidSanitizedRecord[]} */
    const loose = report.groupChats;
    expect(loose.map((entry) => entry.name).sort()).toEqual(['13.jsonl', '14.jsonl']);

    await api.postJson('/api/groups/edit', { ...group, chats: [12, 14] });
    const hashes = loose.map((entry) => entry.hash);
    const reply = await api.post('/api/data-maid/delete', { token, hashes });
    expect(reply.status).toBe(409);
    for (const id of [13, 14]) {
        expect(fs.readFileSync(path.join(directory, `${id}.jsonl`), 'utf8')).toBe(contents);
    }
});
