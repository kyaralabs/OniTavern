import { hash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';

import { createChatWriter } from '#shared/chat-save.ts';
import { ApiClient, createDataRoot, startServer } from '../util/test-server.ts';

const root = createDataRoot();
const user = path.join(root, 'default-user');
const header = { chat_metadata: { integrity: 'original' } };
const patch = '/api/chats/patch';
let server: Awaited<ReturnType<typeof startServer>>;
let api: ApiClient;

beforeAll(async () => {
    server = await startServer({
        dataRoot: root,
        env: {
            SILLYTAVERN_BACKUPS_CHAT_ENABLED: 'true',
            SILLYTAVERN_BACKUPS_CHAT_THROTTLEINTERVAL: '0',
            SILLYTAVERN_BACKUPS_CHAT_CHECKINTEGRITY: 'true',
        },
    });
    api = await new ApiClient(server.url).init();
    fs.mkdirSync(path.join(user, 'chats/Mira'), { recursive: true });
}, 30_000);

afterAll(async () => {
    await server?.stop();
    fs.rmSync(root, { recursive: true, force: true });
});

function withRevision(route: string, body: object, headers: Record<string, string> = { 'X-Chat-Revision': '1' }) {
    return fetch(server.url + route, {
        method: 'POST',
        headers: {
            Cookie: api.cookie,
            'X-CSRF-Token': api.token,
            'Content-Type': 'application/json',
            ...headers,
        },
        body: JSON.stringify(body),
    });
}

test.each([
    { route: '/api/chats', target: { avatar_url: 'Mira.png', file_name: 'threshold' } },
    { route: '/api/chats/group', target: { id: 'threshold' } },
])('$route patches from 32 saved messages and uses a full save to shorten the chat', async ({ route, target }) => {
    const messages = Array.from({ length: 31 }, (_, i) => ({ mes: String(i) }));
    await api.postJson(route + '/save', { ...target, chat: [header, ...messages] });
    const requests: { path: string; body: object }[] = [];
    const writer = createChatWriter({
        getHeaders: () => ({}),
        post(path, body, { headers }) {
            requests.push({ path, body });
            return withRevision(path, body, headers);
        },
        onConflict: () => {
            throw new Error('Unexpected chat conflict');
        },
    });
    await writer.loadChatFile(target);
    writer.markChatReady();
    const current = { ...target };
    const save = () => writer.saveChatFile(current, header, messages, false);
    messages.push({ mes: '32nd' });
    const full = await save();
    messages.push({ mes: '33rd' });
    const appended = await save();
    messages.pop();
    const shortened = save();
    // A view switching files must not redirect an already queued edit.
    if ('id' in current) current.id = 'other';
    else current.file_name = 'other';
    const response = await shortened;
    if (!full || !appended || !response) throw new Error('Expected all three chat saves to return a response');
    expect(response.ok).toBe(true);
    expect(requests.slice(1)).toMatchObject([
        { path: route + '/save' },
        {
            path: patch,
            body: { count: 32, offset: 32, revision: full.headers.get('X-Chat-Revision'), messages: [{ mes: '33rd' }] },
        },
        { path: route + '/save', body: { base_revision: appended.headers.get('X-Chat-Revision') } },
    ]);
    expect(await api.postJson(route + '/get', target)).toEqual([header, ...messages]);
});

test('a broken row fails the whole load, with or without a revision', async () => {
    const target = { avatar_url: 'Mira.png', file_name: 'broken' };
    const file = path.join(user, 'chats/Mira/broken.jsonl');
    fs.writeFileSync(file, JSON.stringify(header) + '\nnull\n{"mes":"last"}');
    expect((await withRevision('/api/chats/get', target)).status).toBe(500);
    expect((await api.post('/api/chats/get', target)).status).toBe(500);
});

test('append and edit preserve untouched JSONL bytes and back up the complete chat', async () => {
    const target = { avatar_url: 'Mira.png', file_name: 'editing' };
    const file = path.join(user, 'chats/Mira/editing.jsonl');
    const lines = [JSON.stringify(header), '{ "mes": "你好", "legacy": true }', '{"mes":"short"}'];
    fs.writeFileSync(file, lines.join('\n'));
    const loaded = await withRevision('/api/chats/get', target);
    expect(await loaded.json()).toEqual(lines.map((line) => JSON.parse(line)));
    let revision = loaded.headers.get('X-Chat-Revision');
    expect(revision).toBe(hash('sha256', lines.join('\n')));

    const updated = { chat_metadata: { ...header.chat_metadata, note: 'new' } };
    const backups = path.join(user, 'backups');
    for (const { offset, mes } of [
        { offset: 2, mes: 'last 🌱' },
        { offset: 1, mes: 'longer\nreply 🌍' },
        { offset: 1, mes: 'é' },
    ]) {
        const body = { ...target, revision, count: lines.length - 1, header: updated, offset, messages: [{ mes }] };
        const response = await api.post(patch, body);
        expect(await response.json()).toEqual({ ok: true });
        lines[0] = JSON.stringify(updated);
        lines[offset + 1] = JSON.stringify({ mes });
        const expected = lines.join('\n');
        expect(fs.readFileSync(file, 'utf8')).toBe(expected);
        revision = response.headers.get('X-Chat-Revision');
        expect(revision).toBe(hash('sha256', expected));
        const files = fs.readdirSync(backups).filter((name) => name.startsWith('chat_mira_'));
        expect(files.map((name) => fs.readFileSync(path.join(backups, name), 'utf8'))).toContain(expected);
    }
});

test.each([
    { route: '/api/chats', target: { avatar_url: 'Mira.png', file_name: 'race' }, name: 'chats/Mira/race.jsonl' },
    { route: '/api/chats/group', target: { id: 'race' }, name: 'group chats/race.jsonl' },
])('$route accepts one competing append, then only an identical full retry', async ({ route, target, name }) => {
    const file = path.join(user, name);
    const chat = [header, { mes: 'first' }];
    const saved = await withRevision(route + '/save', { ...target, chat });
    const revision = saved.headers.get('X-Chat-Revision');
    expect(revision).toBe(hash('sha256', fs.readFileSync(file)));
    const loaded = await withRevision(route + '/get', target);
    expect(loaded.headers.get('X-Chat-Revision')).toBe(revision);
    const base = { ...target, revision, count: 1, header, offset: 1 };
    const attempts = [{ mes: 'left' }, { mes: 'right' }];
    const results = await Promise.all(attempts.map((message) => api.post(patch, { ...base, messages: [message] })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const winner = results.findIndex((r) => r.ok);
    const expected = [...chat, attempts[winner]].map((row) => JSON.stringify(row)).join('\n');
    expect(fs.readFileSync(file, 'utf8')).toBe(expected);

    // A lost response can trigger a full retry. Even the winning retry must not rewrite the file.
    fs.utimesSync(file, 1, 1);
    const retries = attempts.map((message) => ({ ...target, base_revision: revision, chat: [...chat, message] }));
    const stale = await withRevision(route + '/save', retries[1 - winner]);
    expect(stale.status).toBe(409);
    const retry = await withRevision(route + '/save', retries[winner]);
    expect(retry.status).toBe(200);
    expect(retry.headers.get('X-Chat-Revision')).toBe(hash('sha256', expected));
    expect(fs.statSync(file).mtimeMs).toBe(1000);
    expect(fs.readFileSync(file, 'utf8')).toBe(expected);
});

test('invalid counts, gaps and mismatched integrity leave the chat intact', async () => {
    const file = path.join(user, 'chats/Mira/invalid.jsonl');
    const original = JSON.stringify(header) + '\n{"mes":"first"}';
    fs.writeFileSync(file, original);
    const target = { avatar_url: 'Mira.png', file_name: 'invalid' };
    const body = {
        ...target,
        revision: hash('sha256', original),
        count: 1,
        header,
        offset: 1,
        messages: [{ mes: 'next' }],
    };
    for (const invalid of [{ count: 2 }, { offset: 2 }, { offset: -1 }]) {
        const response = await api.post(patch, { ...body, ...invalid });
        expect(response.status).toBeGreaterThanOrEqual(400);
        expect(response.status).toBeLessThan(500);
    }
    const mismatch = await api.post(patch, { ...body, header: { chat_metadata: { integrity: 'other' } } });
    expect(mismatch.status).toBe(400);
    expect(await mismatch.json()).toEqual({ error: 'integrity' });
    expect(fs.readFileSync(file, 'utf8')).toBe(original);

    // An edit outside the app can leave the line count, file length and integrity slug unchanged.
    const edited = original.replace('first', 'other');
    fs.writeFileSync(file, edited);
    expect((await api.post(patch, body)).status).toBe(409);
    expect(fs.readFileSync(file, 'utf8')).toBe(edited);
});
