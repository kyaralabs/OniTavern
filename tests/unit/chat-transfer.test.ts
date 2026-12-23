import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';

import { ApiClient, createDataRoot, startServer } from '../util/test-server.ts';

type CharacterImport = { res: boolean; fileNames: string[] };
type GroupImport = { res: string };

// Some of these requests used to stop the server or never answer.
const root = createDataRoot();
const chats = path.join(root, 'default-user/chats/Mira');
const chat = { avatar_url: 'Mira.png', file: 'cut.jsonl', is_group: false };
let server: Awaited<ReturnType<typeof startServer>>;
let api: ApiClient;

beforeAll(async () => {
    // Make separate imports use the same millisecond, even on a slow filesystem.
    const clock = encodeURIComponent('const now = Date.now(); Date.now = () => now;');
    server = await startServer({ dataRoot: root, env: { NODE_OPTIONS: `--import=data:text/javascript,${clock}` } });
    api = await new ApiClient(server.url).init();
    fs.mkdirSync(chats, { recursive: true });
}, 30_000);

afterAll(async () => {
    await server?.stop();
    fs.rmSync(root, { recursive: true, force: true });
});

function upload(data: object, format?: string) {
    const form = new FormData();
    form.set('avatar_url', chat.avatar_url);
    form.set('character_name', 'Mira');
    form.set('user_name', 'Ivy');
    if (format) form.set('file_type', format);
    form.set('avatar', new Blob([JSON.stringify(data)]), 'notes.' + (format ?? 'txt'));
    return form;
}

test('unsupported and missing import formats are refused and the upload is removed', async () => {
    for (const format of ['txt', undefined]) {
        expect((await api.post('/api/chats/import', upload({ chat_metadata: {} }, format))).status).toBe(400);
        expect(fs.readdirSync(path.join(root, '_uploads'))).toEqual([]);
    }
});

test('CAI Tools histories keep their speakers and leave an earlier import in the same millisecond intact', async () => {
    const earlier = upload({ chat_metadata: { note: 'Keep me' } }, 'jsonl');
    const [existing] = (await api.postJson<CharacterImport>('/api/chats/import', earlier)).fileNames;
    const first = {
        msgs: [
            { src: { is_human: true }, text: 'Ready?' },
            { src: { is_human: false }, text: 'Yes' },
        ],
    };
    const second = { msgs: [{ src: { is_human: false }, text: 'Another day ☂' }] };
    const form = upload({ histories: { histories: [first, second] } }, 'json');
    const result = await api.postJson<CharacterImport>('/api/chats/import', form);
    expect(result.res).toBe(true);
    expect(result.fileNames).toHaveLength(2);
    const [a, b] = result.fileNames;
    const read = (name: string) =>
        fs
            .readFileSync(path.join(chats, name), 'utf8')
            .split('\n')
            .map((line) => JSON.parse(line));
    expect(read(existing)).toEqual([{ chat_metadata: { note: 'Keep me' } }]);
    expect(read(a)).toMatchObject([
        { chat_metadata: {} },
        { name: 'Ivy', is_user: true, mes: 'Ready?' },
        { name: 'Mira', is_user: false, mes: 'Yes' },
    ]);
    expect(read(b)).toMatchObject([{ chat_metadata: {} }, { name: 'Mira', is_user: false, mes: 'Another day ☂' }]);
});

test('group imports in the same millisecond return distinct IDs that open the right chat', async () => {
    const route = '/api/chats/group/import';
    const first = await api.postJson<GroupImport>(route, upload({ name: 'Ivy', mes: 'First' }, 'jsonl'));
    const second = await api.postJson<GroupImport>(route, upload({ name: 'Mira', mes: 'Second' }, 'jsonl'));
    expect(await api.postJson('/api/chats/group/get', { id: first.res })).toEqual([{ name: 'Ivy', mes: 'First' }]);
    expect(await api.postJson('/api/chats/group/get', { id: second.res })).toEqual([{ name: 'Mira', mes: 'Second' }]);
});

test('a malformed second history or JSONL header leaves no partial import or upload', async () => {
    const before = fs.readdirSync(chats);
    const first = { msgs: [{ src: { is_human: true }, text: 'First' }] };
    const broken = { msgs: [{ src: {}, text: 'Unknown speaker' }] };
    const form = upload({ histories: { histories: [first, broken] } }, 'json');
    expect(await api.postJson('/api/chats/import', form)).toEqual({ error: true });
    expect(await api.postJson('/api/chats/import', upload({}, 'jsonl'))).toEqual({ error: true });
    expect(fs.readdirSync(chats)).toEqual(before);
    expect(fs.readdirSync(path.join(root, '_uploads'))).toEqual([]);
});

test('an incomplete last record fails the whole text export but the raw chat can still be saved', async () => {
    const raw = '{"chat_metadata":{}}\n{"name":"Mira","mes":"Hi"}\n{"name":"Mira","mes":"Truncated';
    fs.writeFileSync(path.join(chats, chat.file), raw);
    const text = await api.post('/api/chats/export', { ...chat, format: 'txt' });
    expect(text.status).toBe(400);
    expect(await text.json()).toEqual({ message: expect.stringMatching(/JSONL/) });
    const jsonl = await api.postJson<{ result: string }>('/api/chats/export', { ...chat, format: 'jsonl' });
    expect(jsonl.result).toBe(raw);
});

test('a stream read error returns a JSON error and the server stays up', async () => {
    fs.mkdirSync(path.join(chats, 'unreadable.jsonl'));
    const response = await api.post('/api/chats/export', { ...chat, file: 'unreadable.jsonl', format: 'txt' });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ message: expect.stringContaining('Could not read') });
    expect((await api.post('/api/ping')).status).toBe(204);
});

test('legacy JSONL message fields survive opening and saving character and group chats', async () => {
    const rows = [{ chat_metadata: {} }, { name: 'Ivy', is_user: 1, mes: 'Hello', extra: { legacy: true } }];
    const raw = rows.map((row) => JSON.stringify(row)).join('\n');
    for (const group of [false, true]) {
        const route = group ? '/api/chats/group/' : '/api/chats/';
        const form = upload({}, 'jsonl');
        form.set('avatar', new Blob([raw]), 'legacy.jsonl');
        const imported = await api.postJson<CharacterImport | GroupImport>(route + 'import', form);
        const target = group
            ? { id: imported.res }
            : { avatar_url: chat.avatar_url, file_name: path.parse((imported as CharacterImport).fileNames[0]).name };
        const opened = await api.postJson(route + 'get', target);
        expect(opened).toEqual(rows);
        expect(await api.postJson(route + 'save', { ...target, chat: opened })).toEqual({ ok: true });
        expect(await api.postJson(route + 'get', target)).toEqual(rows);
    }
});
