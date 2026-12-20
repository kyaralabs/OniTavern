import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, test } from 'vitest';

import { GOLDEN } from '../util/fixtures.js';
import { usePair } from '../util/pair.js';

describe('the backups of chats', () => {
    const servers = usePair({ userTemplate: GOLDEN });
    const list = '/api/backups/chat/get';
    const download = '/api/backups/chat/download';
    const remove = '/api/backups/chat/delete';
    const chat = fs.readFileSync(path.join(GOLDEN, 'chats', 'Mira', 'Mira - long logbook.jsonl'));

    // The server makes a backup as a chat is saved, under a name with the time. These are put there by hand, with
    // a time of their own: the list gives the time of a file that holds no message.
    beforeAll(() => {
        servers.pair.eachSide((side) => {
            const folder = path.join(side.userDirectory, 'backups');
            const changed = new Date('2026-01-02T03:04:05Z');
            /** @type {(name: string, content: string | Buffer) => void} */
            const put = (name, content) => {
                fs.writeFileSync(path.join(folder, name), content);
                fs.utimesSync(path.join(folder, name), changed, changed);
            };
            fs.mkdirSync(folder, { recursive: true });
            put('chat_mira.jsonl', chat);
            put('chat_zoë ☂.jsonl', chat);
            put('chat_empty.jsonl', '');
            put('chat_cut.jsonl', '{"chat_metadata":{}}\n{"name":"Mira","mes":"Hi"}\n{"name":"Mi');
            put('chat_note.txt', 'No chat.');
            put('settings_old.json', '{}');
            fs.mkdirSync(path.join(folder, 'chat_folder.jsonl'));
        });
    });

    test('a schema exception cannot cover a different field or a tolerated request', async () => {
        const visitor = await servers.open();
        const malformed = { path: download, json: { name: 7 } };
        await expect(visitor.same({ ...malformed, schemaIssue: 'body.other (expected string)' }, 500)).rejects.toThrow(
            download,
        );
        const { candidate } = await visitor.send(malformed);
        const { reference } = await visitor.send({ path: download, json: { name: 'chat_mira.jsonl', extra: true } });
        expect(reference.description.status).toBe(200);
        expect(() => visitor.compare({ reference, candidate })).toThrow(download);
    });

    test('the list', async () => {
        const visitor = await servers.open();
        const backups = await visitor.same({ path: list, json: {} }, 200);
        expect(backups.headers['content-type']).toEqual(['application/json; charset=utf-8']);
        expect(backups.json.map((/** @type {{ file_name: string }} */ backup) => backup.file_name).sort()).toEqual([
            'chat_cut.jsonl',
            'chat_empty.jsonl',
            'chat_mira.jsonl',
            'chat_zoë ☂.jsonl',
        ]);
        await visitor.same({ method: 'POST', path: list }, 200);
    });

    test('a backup is sent to be saved, whole or in part', async () => {
        const visitor = await servers.open();
        const name = 'chat_zoë ☂.jsonl';
        const sent = await visitor.same({ path: download, json: { name } }, 200);
        expect(sent.raw.body).toEqual(chat);
        expect(sent.headers['content-disposition']?.[0]).toContain('attachment; filename=');
        expect(sent.headers.etag).toHaveLength(1);
        const etag = sent.raw.headers?.find(([header]) => header.toLowerCase() === 'etag')?.[1] ?? '';

        const part = await visitor.same({ path: download, json: { name }, headers: { range: 'bytes=5-14' } }, 206);
        expect(part.raw.body).toEqual(chat.subarray(5, 15));
        await visitor.same({ path: download, json: { name }, headers: { range: 'bytes=9999999-' } }, 416);
        // A visitor who has the file is told so, since the answer of a file keeps its ETag.
        await visitor.same({ path: download, json: { name }, headers: { 'if-none-match': etag } }, 304);
        await visitor.same({ path: download, json: { name: 'chat_empty.jsonl' } }, 200);
        // The slashes of a name are left out.
        await visitor.same({ path: download, json: { name: '/chat_empty.jsonl' } }, 200);
        await visitor.same({ path: download, json: { name: `../backups/${name}` } }, 400);
    });

    test('what is no backup of a chat is not sent', async () => {
        const visitor = await servers.open();
        await visitor.same({ path: download, json: { name: 'chat_gone.jsonl' } }, 404);
        await visitor.same({ path: download, json: { name: 'settings_old.json' } }, 400);
        // A folder: the server has nothing to send, and finds no other route.
        await visitor.same({ path: download, json: { name: 'chat_folder.jsonl' } }, 404);
        await visitor.same({ path: download, json: { name: 7 }, schemaIssue: 'body.name (expected string)' }, 500);
    });

    test('a backup is deleted', async () => {
        const visitor = await servers.open();
        const name = 'chat_mira.jsonl';
        await visitor.same({ path: remove, json: { name } }, 200);
        await visitor.same({ path: remove, json: { name } }, 404);
        await servers.pair.sameData();
        await visitor.same({ path: remove, json: { name: 'settings_old.json' } }, 400);
        await visitor.same({ path: remove, json: { name: 'chat_folder.jsonl' } }, 500);
        await visitor.same({ path: remove, json: { name: 7 }, schemaIssue: 'body.name (expected string)' }, 500);
    });
});
