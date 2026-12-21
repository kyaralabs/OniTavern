import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';

import { PIP_CHAT_DATES } from '../accepted-differences.js';
import { formWithFile, GOLDEN } from '../util/fixtures.js';
import { usePair } from '../util/pair.js';

describe('character cards', () => {
    const servers = usePair({
        userTemplate: GOLDEN,
        config: { performance: { lazyLoadCharacters: true }, cacheBuster: { enabled: true } },
    });
    const prefix = '/api/characters/';
    const mira = { avatar_url: 'Mira.png' };
    const picture = fs.readFileSync(path.join(GOLDEN, 'characters', 'Nell.png'));
    const crop = '?crop=' + encodeURIComponent(JSON.stringify({ x: 1, y: 1, width: 4, height: 6 }));

    async function openCharacters() {
        const visitor = await servers.open();
        /** @type {(route: string, json: object, status?: number, issue?: string) => Promise<import('../util/pair.js').Answer>} */
        const post = (route, json, status = 200, issue) =>
            visitor.same({ schemaIssue: issue, path: prefix + route, json }, status);
        return post;
    }

    test('the short list, a full card, and a damaged card', async () => {
        const post = await openCharacters();
        const broken = { avatar_url: 'Broken.png' };
        servers.pair.eachSide(({ userDirectory }) => {
            fs.writeFileSync(path.join(userDirectory, 'characters', broken.avatar_url), 'broken');
        });
        expect((await post('all', {})).json).toContainEqual(
            expect.objectContaining({ avatar: 'Mira.png', shallow: true }),
        );
        expect((await post('get', mira)).json.data.description).toBeTruthy();
        expect((await post('get', broken)).json).toEqual({ date_added: 0, date_last_chat: 0, chat_size: 0 });
        await post('export', { ...broken, format: 'png' }, 500);
        await post('export', { ...broken, format: 'json' }, 400);
        await post('get', { avatar_url: 'Missing.png' }, 404);
        await post('get', { avatar_url: 'folder/Mira.png' }, 400);
    });

    test('the chat list can include metadata or just filenames', async () => {
        const post = await openCharacters();
        const simple = await post('chats', { ...mira, simple: true });
        expect(simple.json).toContainEqual({ file_name: 'Mira - long logbook.jsonl', file_id: 'Mira - long logbook' });
        const full = await post('chats', { ...mira, metadata: true });
        expect(full.json).toContainEqual(
            expect.objectContaining({ chat_metadata: expect.objectContaining({ world_info: 'Old Atlas' }) }),
        );
        expect((await post('chats', { avatar_url: 'Missing.png' })).json).toEqual({ error: true });
    });

    test('creation, text edits and both ways to replace the picture', async () => {
        const visitor = await servers.open();
        const fields = { ch_name: 'Iris', file_name: 'Slot' };
        const created = await visitor.same(
            { path: prefix + 'create' + crop, form: formWithFile('a.png', picture, fields) },
            200,
        );
        expect(created.text).toBe('Slot.png');
        const card = { avatar_url: created.text };
        const chats = await visitor.same({ path: prefix + 'chats', json: card }, 200);
        expect(chats.json).toEqual([]);
        await servers.pair.sameData();

        const edit = {
            ...card,
            ch_name: 'Iris',
            chat: 'Log',
            create_date: '2021-02-01',
            description: 'Keeper',
        };
        const plain = await visitor.same({ path: prefix + 'edit', json: edit }, 200);
        expect(plain.headers['clear-site-data']).toBeUndefined();
        await servers.pair.sameData();

        const form = formWithFile('a.png', picture, { ...edit, description: 'Sailor' });
        const saved = await visitor.same({ path: prefix + 'edit', form }, 200);
        expect(saved.headers['clear-site-data']).toEqual(['"cache"']);
        await servers.pair.sameData();
        const replaced = await visitor.same(
            { path: prefix + 'edit-avatar' + crop, form: formWithFile('a.png', picture, card) },
            200,
        );
        expect(replaced.headers['clear-site-data']).toEqual(['"cache"']);
        await visitor.same(
            {
                schemaIssue: 'file (required)',
                path: prefix + 'edit-avatar',
                json: edit,
            },
            400,
        );
        await visitor.same({ path: prefix + 'edit', json: { ...edit, ch_name: '.' } }, 400);
        await visitor.same({ path: prefix + 'create', json: { ...fields, file_name: 'bad/path' } }, 400);
    });

    test('a rename moves the chats and deletion can remove them', async () => {
        const post = await openCharacters();
        const old = { avatar_url: 'Old Tom.png' };
        await post('rename', { ...old, new_name: '/' }, 400);
        const renamed = await post('rename', { ...old, new_name: 'Thomas' });
        expect(renamed.json).toEqual({ avatar: 'Thomas.png' });
        const card = { avatar_url: renamed.json.avatar };
        expect((await post('chats', { ...card, simple: true })).json).toHaveLength(1);
        await servers.pair.sameData();
        await post('delete', { ...card, delete_chats: true });
        await post('delete', card, 400);
        expect((await post('chats', card)).json).toEqual({ error: true });
    });

    test('a single merge and a filtered bulk merge', async () => {
        const post = await openCharacters();
        const route = 'merge-attributes';
        await post(route, { avatar: 'Bram.png', data: { extensions: { note: 'remove' } } });
        await servers.pair.sameData();
        const result = await post(route, {
            avatars: ['Bram.png', 'Cora.png', 'Missing.png'],
            filter: { path: 'data.extensions.note' },
            data: { data: { creator: 'Ivy', extensions: { note: '__@@UNSET@@__' } } },
        });
        expect(result.json).toEqual({ updated: ['Bram.png'], skipped: ['Cora.png'], failed: ['Missing.png'] });
        await post(route, { avatar: 'Zoë.png' }, 400);
        await post(route, { avatars: ['bad/path.png'], data: {} }, 400);
    });

    test('a duplicate skips an occupied copy number', async () => {
        const post = await openCharacters();
        servers.pair.eachSide(({ userDirectory }) => {
            const folder = path.join(userDirectory, 'characters');
            fs.copyFileSync(path.join(folder, 'Mira.png'), path.join(folder, 'Mira_009.png'));
            fs.copyFileSync(path.join(folder, 'Cora.png'), path.join(folder, 'Mira_10.png'));
        });
        expect((await post('duplicate', mira)).json).toEqual({ path: 'Mira_1.png' });
        expect((await post('duplicate', { avatar_url: 'Mira_009.png' })).json).toEqual({ path: 'Mira_11.png' });
        await post('duplicate', { avatar_url: 'Missing.png' }, 404);
    });

    test('imports keep the chosen filename, archive assets and the speaker of imported chats', async () => {
        const visitor = await servers.open();
        const route = prefix + 'import';
        /** @param {string} file */
        const fixture = (file) => fs.readFileSync(path.join(GOLDEN, '..', 'imports', file));
        for (const [file, type, expected] of [
            ['Kestrel.charx', 'charx', 'Kestrel'],
            ['Pip.byaf', 'byaf', 'Pip the Puffin'],
            ['Juniper (V2).json', 'json', 'Existing'],
        ]) {
            const fields = { file_type: type, user_name: 'Ivy', preserved_name: type === 'json' ? 'Existing.png' : '' };
            const imported = await visitor.same({ path: route, form: formWithFile(file, fixture(file), fields) }, 200);
            expect(imported.json).toEqual({ file_name: expected });
            if (file === 'Pip.byaf') {
                servers.pair.eachSide(({ name, userDirectory }) => {
                    const folder = path.join(userDirectory, 'chats', expected);
                    const chats = fs
                        .readdirSync(folder)
                        .filter((entry) => /^Harbour rock - .* imported\.jsonl$/.test(entry));
                    expect(chats).toHaveLength(1);
                    const chat = path.join(folder, chats[0]);
                    const lines = fs
                        .readFileSync(chat, 'utf8')
                        .split('\n')
                        .map((line) => JSON.parse(line));
                    expect(lines.slice(2).map((message) => message.send_date)).toEqual(PIP_CHAT_DATES[name]);
                    // Settle just these two fields before the full data comparison.
                    if (name === 'reference') {
                        [lines[2].send_date, lines[3].send_date] = PIP_CHAT_DATES.candidate;
                        fs.writeFileSync(chat, lines.map((line) => JSON.stringify(line)).join('\n'));
                    }
                });
            }
        }
        const png = formWithFile('a.png', picture, { file_type: 'png' });
        expect((await visitor.same({ path: route, form: png }, 200)).json).toEqual({ file_name: 'Nell1' });
        const yaml = formWithFile('a.yml', 'name: Petrel\ngreeting: Hello', { file_type: 'yml' });
        expect((await visitor.same({ path: route, form: yaml }, 200)).json).toEqual({ file_name: 'Petrel' });
        const invalid = formWithFile('a.json', '{}', { file_type: 'json' });
        await visitor.same({ path: route, form: invalid }, 400);
    });

    test('export sends a PNG attachment or indented JSON with private fields cleared', async () => {
        const post = await openCharacters();
        const avatar_url = 'Zoë #2.png';
        servers.pair.eachSide(({ userDirectory }) => {
            fs.copyFileSync(
                path.join(GOLDEN, 'characters', 'Mira.png'),
                path.join(userDirectory, 'characters', avatar_url),
            );
        });
        const png = await post('export', { avatar_url, format: 'png' });
        expect(png.headers['content-disposition']).toEqual(['attachment; filename="Zo%C3%AB%20#2.png"']);
        const json = await post('export', { avatar_url, format: 'json' });
        expect(json.json.data.extensions.fav).toBe(false);
        expect(json.raw.body.toString()).toBe(JSON.stringify(json.json, null, 4));
        await post('export', { avatar_url, format: 'other' }, 400, 'body.format (invalid value)');
    });
});
