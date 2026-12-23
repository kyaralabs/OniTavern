import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';

import type { ChatInfo } from '../../../src/endpoints/chats.ts';
import { formWithFile, GOLDEN } from '../util/fixtures.ts';
import { usePair } from '../util/pair.ts';

describe('chats', () => {
    const servers = usePair({ userTemplate: GOLDEN });
    const mira = { avatar_url: 'Mira.png', character_name: 'Mira', user_name: 'Ivy' };

    async function openChats() {
        const visitor = await servers.open();
        const post = <Json = unknown>(route: string, json: object, status = 200, issue?: string) =>
            visitor.same<Json>({ schemaIssue: issue, path: '/api/chats/' + route, json }, status);
        return post;
    }

    test('opting into a revision leaves the full chat and save response unchanged', async () => {
        const visitor = await servers.open();
        const headers = { 'x-chat-revision': '1' };
        const target = { avatar_url: mira.avatar_url, file_name: 'Revision' };
        const chat = [{ chat_metadata: { integrity: 'test' } }, { mes: 'First' }];
        await visitor.same({ path: '/api/chats/save', headers, json: { ...target, chat } }, 200);
        await visitor.same({ path: '/api/chats/get', headers, json: target }, 200);
        await servers.pair.sameData();
    });

    test('search finds words across messages, and a pinned chat keeps its metadata and place', async () => {
        const post = await openChats();
        const group = await post('search', { group_id: '1735689600000', query: 'PAPERS   ferry' });
        expect(group.json).toMatchObject([{ file_name: '1735689600001', message_count: 3 }]);
        const found = await post<ChatInfo[]>('search', { avatar_url: mira.avatar_url, query: 'storm gulls' });
        expect(found.json).toMatchObject([{ file_name: 'Mira - 2025-06-01@18h30m00s' }]);
        expect((await post('search', { avatar_url: mira.avatar_url, query: 'gulls absent' })).json).toEqual([]);

        const pinned = { avatar: mira.avatar_url, file_name: found.json[0].file_name + '.jsonl' };
        const recent = await post<ChatInfo[]>('recent', { pinned: [pinned], max: 1, metadata: true });
        expect(recent.json).toHaveLength(2);
        expect(recent.json[0]).toMatchObject({ ...pinned, chat_metadata: { world_info: 'Old Atlas' } });
    });

    test('a renamed pin keeps its place ahead of newer chats with the same filename', async () => {
        const visitor = await servers.open();
        const pin = { avatar: mira.avatar_url, file_name: 'Journal.jsonl' };
        // Keep all three newer than the copied chats and outside the one-minute window for "now".
        const start = Math.floor(Date.now() / 1000) + 86_400;
        servers.pair.eachSide(({ userDirectory }) => {
            for (const [index, name] of ['Mira', 'Old Tom', 'Vela'].entries()) {
                const file = path.join(userDirectory, 'chats', name, pin.file_name);
                fs.writeFileSync(file, JSON.stringify({ name, mes: 'Journal entry' }));
                const modified = start + index * 10;
                fs.utimesSync(file, modified, modified);
            }
        });

        const route = '/api/chats/recent';
        const normal = await visitor.same({ path: route, json: { max: 1, pinned: [{ ...pin, group: '' }] } }, 200);
        expect(normal.json).toMatchObject([pin, { avatar: 'Vela.png' }]);

        // After a rename the browser omits the unused group field. Express then pins all three chats.
        const { candidate } = await visitor.send({ path: route, json: { max: 1, pinned: [pin] } });
        expect(candidate.description.status).toBe(200);
        expect(candidate.description.body?.json).toEqual(normal.json);
    });

    test.for(['character', 'group'])(
        'a %s chat refuses a stale save, then can be overwritten, renamed and deleted',
        async (kind) => {
            const post = await openChats();
            const group = kind === 'group';
            const prefix = group ? 'group/' : '';
            const original = 'First';
            const renamed = 'Second ☂';
            const folder = group ? 'group chats' : 'chats/Mira';
            const target = (name: string) => (group ? { id: name } : { avatar_url: mira.avatar_url, file_name: name });
            const existing = [{ chat_metadata: { integrity: 'old' } }, { name: 'Ivy', mes: 'Keep me' }];
            servers.pair.eachSide(({ userDirectory }) => {
                const file = path.join(userDirectory, folder, original + '.jsonl');
                fs.writeFileSync(file, existing.map((item) => JSON.stringify(item)).join('\n'));
            });
            const chat = [{ chat_metadata: { integrity: 'new' } }, { name: 'Mira', mes: 'A new message' }];
            const save = { ...target(original), chat };
            expect((await post(prefix + 'save', save, 400)).json).toEqual({ error: 'integrity' });
            expect((await post(prefix + 'get', target(original))).json).toEqual(existing);
            expect((await post(prefix + 'save', { ...save, force: true })).json).toEqual({ ok: true });
            // Only the candidate snapshots the chat before replacing it. Compare everything else as usual.
            const backups = path.join(servers.pair.candidate.userDirectory, 'backups');
            const copies = fs.readdirSync(backups).filter((file) => file.startsWith('chat_pre_overwrite_'));
            expect(copies).toHaveLength(1);
            const snapshot = path.join(backups, copies[0]);
            expect(fs.readFileSync(snapshot, 'utf8')).toBe(existing.map((item) => JSON.stringify(item)).join('\n'));
            fs.unlinkSync(snapshot);
            await servers.pair.sameData();

            const owner = group ? { is_group: true } : { is_group: false, avatar_url: mira.avatar_url };
            const rename = {
                ...owner,
                original_file: original + '.jsonl',
                renamed_file: renamed + '.jsonl',
            };
            expect((await post('rename', rename)).json).toEqual({ ok: true, sanitizedFileName: renamed });
            await post('rename', rename, 400);
            expect((await post(prefix + 'get', target(original))).json).toEqual([]);
            expect((await post(prefix + 'get', target(renamed))).json).toEqual(chat);
            const remove = group ? { id: renamed } : { avatar_url: mira.avatar_url, chatfile: renamed };
            await post(prefix + 'delete', remove);
            await post(prefix + 'delete', remove, 400);
            await post('export', { ...owner, file: renamed + '.jsonl' }, 404);
        },
    );

    test('a new character gets an empty chat folder before the first file is saved', async () => {
        const post = await openChats();
        const target = { avatar_url: 'New.png', file_name: 'First' };
        expect((await post('get', target)).json).toEqual({});
        expect((await post('get', target)).json).toEqual([]);
        await post('get', { ...target, avatar_url: 'other/New.png' }, 400);
        await post('save', { ...target, chat: 'not an array' }, 400, 'body.chat (expected array)');
    });

    test('a group import keeps the uploaded bytes and its ID works for reading details and exporting', async () => {
        const visitor = await servers.open();
        const raw =
            '{"chat_metadata":{"note_prompt":"Meet here"}}\r\n{"name":"Cora","mes":"Ready","send_date":"July 2, 2025 10:01am"}';
        const replies = await visitor.send({ path: '/api/chats/group/import', form: formWithFile('crew.jsonl', raw) });
        expect(visitor.compare(replies, 200).json).toEqual({ res: '<now:humanized>' });
        const id = (side: 'reference' | 'candidate') => JSON.parse(String(replies[side].exchange.body)).res;
        const info = await visitor.same(({ name }) => ({ path: '/api/chats/group/info', json: { id: id(name) } }), 200);
        expect(info.json).toMatchObject({ chat_items: 1, mes: 'Ready' });
        const exported = await visitor.same<{ result: string }>(
            ({ name }) => ({
                path: '/api/chats/export',
                json: { is_group: true, file: id(name) + '.jsonl', format: 'jsonl', exportfilename: 'crew.jsonl' },
            }),
            200,
        );
        expect(exported.json.result).toBe(raw);
    });

    test('JSON import assigns speakers and rejects an unknown format', async () => {
        const visitor = await servers.open();
        const upload = (data: object) => ({
            path: '/api/chats/import',
            form: formWithFile('messages.json', JSON.stringify(data), { ...mira, file_type: 'json' }),
        });
        expect((await visitor.same(upload({}), 200)).json).toEqual({ error: true });
        const replies = await visitor.send(
            upload({
                data_visible: [
                    ['', 'Hello'],
                    ['Ready?', 'Yes'],
                ],
            }),
        );
        expect(visitor.compare<{ res: boolean }>(replies, 200).json.res).toBe(true);
        const read = await visitor.same<unknown[]>(({ name }) => {
            const [file] = JSON.parse(String(replies[name].exchange.body)).fileNames;
            return { path: '/api/chats/get', json: { avatar_url: mira.avatar_url, file_name: path.parse(file).name } };
        }, 200);
        expect(read.json.slice(1)).toMatchObject([
            { name: 'Mira', mes: 'Hello' },
            { name: 'Ivy', mes: 'Ready?' },
            { name: 'Mira', mes: 'Yes' },
        ]);
    });

    test('text export uses the displayed messages and JSONL export keeps every line as saved', async () => {
        const post = await openChats();
        const raw = [
            { chat_metadata: {} },
            { name: 'Ivy', mes: 'Where?' },
            { is_system: true, mes: 'Hidden' },
            { name: 'Mira', mes: 'Here', extra: { display_text: 'Ici\r\n☂' } },
        ]
            .map((line) => JSON.stringify(line))
            .join('\r\n');
        const chat = { avatar_url: mira.avatar_url, file: 'export.jsonl', is_group: false };
        servers.pair.eachSide(({ userDirectory }) =>
            fs.writeFileSync(path.join(userDirectory, 'chats/Mira', chat.file), raw),
        );

        const text = await post('export', { ...chat, format: 'txt', exportfilename: 'Mira.txt' });
        expect(text.json).toEqual({ message: 'Chat saved to Mira.txt', result: 'Ivy: Where?\n\nMira: Ici\n☂\n\n' });
        const jsonl = await post<{ result: string }>('export', {
            ...chat,
            format: 'jsonl',
            exportfilename: 'Mira.jsonl',
        });
        expect(jsonl.json.result).toBe(raw);
    });

    test('a JSONL upload becomes a chat and leaves no temporary copy', async () => {
        const visitor = await servers.open();
        const raw = '{"chat_metadata":{}}\n{"name":"Mira","mes":"Welcome"}';
        const form = formWithFile('welcome.jsonl', raw, { ...mira, file_type: 'jsonl' });
        const replies = await visitor.send({ path: '/api/chats/import', form });
        expect(visitor.compare<{ res: boolean }>(replies, 200).json.res).toBe(true);
        servers.pair.eachSide(({ name, userDirectory, dataRoot }) => {
            const [file] = JSON.parse(String(replies[name].exchange.body)).fileNames;
            expect(fs.readFileSync(path.join(userDirectory, 'chats/Mira', file), 'utf8')).toBe(raw);
            expect(fs.readdirSync(path.join(dataRoot, '_uploads'))).toEqual([]);
        });
    });
});
