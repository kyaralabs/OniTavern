import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, test } from 'vitest';

import type { GroupFile } from '../../../src/endpoints/groups.ts';
import { GOLDEN } from '../util/fixtures.ts';
import { usePair, type Visitor } from '../util/pair.ts';

describe('the groups', () => {
    const servers = usePair({ userTemplate: GOLDEN });
    const to =
        <Json = unknown>(visitor: Visitor, route: string) =>
        (json: unknown, status: number, issue?: string) =>
            visitor.same<Json>({ schemaIssue: issue, path: `/api/groups/${route}`, json }, status);
    const idOf = (group: GroupFile) => group.id;

    // Files that the app does not write, put there by hand: the list reads whatever JSON a file holds.
    beforeAll(() => {
        servers.pair.eachSide((side) => {
            const folder = path.join(side.userDirectory, 'groups');
            fs.writeFileSync(path.join(folder, 'Broken.json'), '{"id":');
            fs.writeFileSync(path.join(folder, 'Capitals.JSON'), '{"id":"Capitals"}');
            fs.writeFileSync(path.join(folder, 'note.txt'), 'No group.');
            fs.mkdirSync(path.join(folder, 'A folder.json'));
        });
    });

    test('the list, with the size and the date of the chats of each group', async () => {
        const visitor = await servers.open();
        const all = await to<GroupFile[]>(visitor, 'all')({}, 200);
        const ids = all.json.map(idOf);
        expect(ids).toContain('1650000000000');
        expect(ids).not.toContain('Capitals');
        const crew = all.json.find((group) => group.id === '1650000000000');
        if (!crew) throw new Error('Missing group 1650000000000');
        expect(crew.chat_size).toBeGreaterThan(0);
        expect(crew.date_last_chat).toBeGreaterThan(0);
        expect(crew.create_date).toBeTypeOf('string');
        expect(all.headers['content-type']).toEqual(['application/json; charset=utf-8']);
    });

    test('a group is made', async () => {
        const visitor = await servers.open();
        const create = to<GroupFile>(visitor, 'create');
        const plain = await create({}, 200);
        expect(plain.json).toMatchObject({ name: 'New Group', members: [], auto_mode_delay: 5 });
        expect(plain.json.chats).toEqual([plain.json.id]);
        // Each server names it after the time: another request between two groups keeps their names apart.
        await to<GroupFile[]>(visitor, 'all')({}, 200);
        const given = {
            name: 'Zoë ☂',
            members: ['Mira.png', 'Cora.png'],
            avatar_url: 'a.png',
            allow_self_responses: 'yes',
            activation_strategy: 2,
            generation_mode: 1,
            disabled_members: ['Cora.png'],
            fav: true,
            chat_id: 'Chat ☂',
            chats: ['Chat ☂', 'Other'],
            auto_mode_delay: 0,
            generation_mode_join_prefix: '<',
            generation_mode_join_suffix: '>',
            chat_metadata: { note: 'dropped' },
            id: 'not kept',
            more: 'not kept',
        };
        const full = await create(given, 200);
        expect(full.json).toMatchObject({ name: 'Zoë ☂', allow_self_responses: true, auto_mode_delay: 0 });
        expect(full.json).not.toHaveProperty('more');
        await servers.pair.sameData();
        await to<GroupFile[]>(visitor, 'all')({}, 200);
        await visitor.same({ method: 'POST', path: '/api/groups/create' }, 200);
        await to<GroupFile[]>(visitor, 'all')({}, 200);
        const answer = await create([1, 2], 200, 'body (expected object)');
        const created = JSON.parse(answer.raw.body.toString());
        expect(created).toMatchObject({ id: expect.stringMatching(/^\d+$/), name: 'New Group', members: [] });
        servers.pair.expectReferenceFile('groups/' + created.id + '.json', JSON.stringify(created, null, 4));
    });

    test('a group is changed and deleted, with its chats', async () => {
        const visitor = await servers.open();
        const edit = to(visitor, 'edit');
        const group = {
            id: '1650000000000',
            name: 'Renamed ☂',
            members: [],
            chats: ['1650000000001'],
            past_metadata: {},
        };
        expect((await edit(group, 200)).json).toEqual({ ok: true });
        await edit({ id: 'New: by edit', name: 'Made by an edit', chats: ['1735689600001', 7, '../settings'] }, 200);
        await edit({ id: 7 }, 200);
        await servers.pair.sameData();
        expect((await edit({ name: 'No id' }, 400, 'body.id (invalid type)')).text).toBe('Bad Request');
        await edit({ id: '' }, 400);
        await edit({ id: 'a/b' }, 400);
        await edit({ id: ['a/b'] }, 400, 'body.id (invalid type)');
        await edit([1, 2], 400, 'body (expected object)');
        await visitor.same({ schemaIssue: 'body.id (invalid type)', method: 'POST', path: '/api/groups/edit' }, 400);

        const remove = to(visitor, 'delete');
        expect((await remove({ id: '1650000000000' }, 200)).json).toEqual({ ok: true });
        // One that is not there, one whose file cannot be read, and one whose chats are another's.
        await remove({ id: '1650000000000' }, 200);
        await remove({ id: 'Broken' }, 200);
        await remove({ id: 'New by edit' }, 200);
        await servers.pair.sameData();
        await remove({ id: 'A folder' }, 500);
        await remove({}, 400, 'body.id (invalid type)');
        await remove({ id: '../settings' }, 400);
        await visitor.same({ schemaIssue: 'body.id (invalid type)', method: 'POST', path: '/api/groups/delete' }, 400);
        const left = await to<GroupFile[]>(visitor, 'all')({}, 200);
        expect(left.json.map(idOf)).not.toContain('1650000000000');
    });
});
