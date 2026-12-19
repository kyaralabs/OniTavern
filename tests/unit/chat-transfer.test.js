import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';

import { ApiClient, createDataRoot, startServer } from '../util/test-server.js';

// These requests used to stop the server or never answer. Run them on a disposable server.
const root = createDataRoot();
const chats = path.join(root, 'default-user/chats/Mira');
const chat = { avatar_url: 'Mira.png', file: 'cut.jsonl', is_group: false };
/** @type {Awaited<ReturnType<typeof startServer>>} */
let server;
/** @type {ApiClient} */
let api;

beforeAll(async () => {
    server = await startServer({ dataRoot: root });
    api = await new ApiClient(server.url).init();
    fs.mkdirSync(chats, { recursive: true });
}, 30_000);

afterAll(async () => {
    await server?.stop();
    fs.rmSync(root, { recursive: true, force: true });
});

test('unsupported and missing import formats are refused and the upload is removed', async () => {
    for (const format of ['txt', undefined]) {
        const form = new FormData();
        form.set('avatar_url', chat.avatar_url);
        form.set('character_name', 'Mira');
        form.set('user_name', 'Ivy');
        if (format) form.set('file_type', format);
        form.set('avatar', new Blob(['{"chat_metadata":{}}']), 'notes.txt');
        expect((await api.post('/api/chats/import', form)).status).toBe(400);
        expect(fs.readdirSync(path.join(root, '_uploads'))).toEqual([]);
    }
});

test('an incomplete last record fails the whole text export but the raw chat can still be saved', async () => {
    const raw = '{"chat_metadata":{}}\n{"name":"Mira","mes":"Hi"}\n{"name":"Mira","mes":"Truncated';
    fs.writeFileSync(path.join(chats, chat.file), raw);
    const text = await api.post('/api/chats/export', { ...chat, format: 'txt' });
    expect(text.status).toBe(400);
    expect(await text.json()).toEqual({ message: expect.stringMatching(/JSONL/) });
    const jsonl = await api.postJson('/api/chats/export', { ...chat, format: 'jsonl' });
    expect(jsonl.result).toBe(raw);
});

test('a stream read error returns a JSON error and the server stays up', async () => {
    fs.mkdirSync(path.join(chats, 'unreadable.jsonl'));
    const response = await api.post('/api/chats/export', { ...chat, file: 'unreadable.jsonl', format: 'txt' });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ message: expect.stringContaining('Could not read') });
    expect((await api.post('/api/ping')).status).toBe(204);
});
