import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, test } from 'vitest';

import { formWithFile, GOLDEN } from '../util/fixtures.js';
import { usePair } from '../util/pair.js';

describe('the worlds', () => {
    const servers = usePair({ userTemplate: GOLDEN });
    /** @type {(visitor: Awaited<ReturnType<typeof servers.open>>, route: string) => (json: any, status: number, issue?: string) => Promise<any>} */
    const to = (visitor, route) => (json, status, issue) =>
        visitor.same(
            {
                schemaIssue: issue,
                path: `/api/worldinfo/${route}`,
                json,
            },
            status,
        );
    const world = { entries: { 0: { uid: 0, key: ['Zoë ☂'], content: 'A town.' } }, name: 'Named inside' };

    // Files that the app does not write, put there by hand: the routes read whatever JSON a file holds.
    beforeAll(() => {
        servers.pair.eachSide((side) => {
            const folder = path.join(side.userDirectory, 'worlds');
            fs.writeFileSync(path.join(folder, 'Broken.json'), '{"entries":');
            fs.writeFileSync(path.join(folder, 'A list.json'), '[1,"two",null]');
            fs.writeFileSync(path.join(folder, 'A text.json'), '"<b>text</b>"');
            fs.writeFileSync(path.join(folder, 'Nothing.json'), 'null');
            fs.writeFileSync(path.join(folder, 'True.json'), 'true');
            fs.writeFileSync(path.join(folder, 'A number.json'), '404');
            fs.mkdirSync(path.join(folder, 'A folder.json'));
        });
    });

    test('a world is read, whatever its file holds', async () => {
        const visitor = await servers.open();
        const get = to(visitor, 'get');
        expect((await get({ name: 'Lumen Atlas' }, 200)).json).toHaveProperty('entries');
        // One that is not there is an empty one.
        expect((await get({ name: 'Gone' }, 200)).json).toEqual({ entries: {} });
        await get({ name: '../settings' }, 200);
        await get({ name: 'A list' }, 200);
        await get({ name: 'A text' }, 200);
        // A file that holds nothing is answered with nothing, and one that is not there with an empty world.
        const nothing = await get({ name: 'Nothing' }, 200);
        expect(nothing.text).toBe('');
        expect(nothing.headers['content-length']).toEqual(['0']);
        await get({ name: 'True' }, 200);
        // An accepted difference: Express took a number for the status of the answer.
        expect((await get({ name: 'A number' }, 200)).json).toBe(404);
        await get({ name: 'Broken' }, 500);
        await get({ name: 'A folder' }, 500);
        await get({ name: 7 }, 200);
        await get({ name: '' }, 400);
        await get({}, 400, 'body.name (invalid type)');
        await visitor.same(
            {
                schemaIssue: 'body.name (invalid type)',
                method: 'POST',
                path: '/api/worldinfo/get',
            },
            400,
        );
    });

    test('a world is saved and deleted', async () => {
        const visitor = await servers.open();
        const edit = to(visitor, 'edit');
        expect((await edit({ name: 'Zoë ☂', data: world }, 200)).json).toEqual({ ok: true });
        await edit({ name: 'Old Atlas', data: { entries: {} } }, 200);
        await edit({ name: '../up/a:b', data: world }, 200);
        await servers.pair.sameData();
        expect((await edit({ data: world }, 400, 'body.name (invalid type)')).text).toBe('World file must have a name');
        expect((await edit({ name: 'x', data: { no: 'entries' } }, 400, 'body.data.entries (invalid type)')).text).toBe(
            'Is not a valid world info file',
        );
        await edit({ name: 'x', data: 'entries' }, 400, 'body.data (expected object)');
        await edit({ name: 'x' }, 400, 'body.data (expected object)');
        // A list has `entries`, as every list: it is kept.
        await edit({ name: 'Kept list', data: [1] }, 200, 'body.data (expected object)');
        servers.pair.expectReferenceFile('worlds/Kept list.json', JSON.stringify([1], null, 4));

        const remove = to(visitor, 'delete');
        await remove({ name: 'Zoë ☂' }, 200);
        // One that is not there is a failure of the server.
        await remove({ name: 'Zoë ☂' }, 500);
        await remove({ name: 'A folder' }, 500);
        await remove({}, 400, 'body.name (invalid type)');
    });

    test('a world is brought in from a file', async () => {
        const visitor = await servers.open();
        const bring = '/api/worldinfo/import';
        const content = JSON.stringify(world);
        const brought = await visitor.same({ path: bring, form: formWithFile('Brought ☂.json', content) }, 200);
        expect(brought.json).toEqual({ name: 'Brought ☂' });
        // The name of the file, whatever its extension and its folder.
        await visitor.same({ path: bring, form: formWithFile('../a/Card.png', content) }, 200);

        const refused = await visitor.same({ path: bring, form: formWithFile('x.json', '{"no":"entries"}') }, 400);
        expect(refused.text).toBe('Is not a valid world info file');
        await visitor.same({ path: bring, form: formWithFile('x.json', 'no JSON') }, 400);
        await visitor.same({ path: bring, form: formWithFile('x.json', '"entries"') }, 400);
        // A file with no name before its extension gets its extension as its name.
        expect((await visitor.same({ path: bring, form: formWithFile('.json', content) }, 200)).json).toEqual({
            name: '.json',
        });
        await visitor.same(
            {
                schemaIssue: 'file (required)',
                path: bring,
                json: { convertedData: content },
            },
            400,
        );
        const none = new FormData();
        none.set('convertedData', content);
        await visitor.same({ schemaIssue: 'file (required)', path: bring, form: none }, 400);
    });

    test.each([
        { name: 'Converted', convertedData: JSON.stringify({ entries: {}, converted: true }), status: 200 },
        { name: 'Rejected', convertedData: 'no JSON', status: 400 },
    ])('a browser-converted world leaves no temporary upload on $status', async ({ name, convertedData, status }) => {
        const visitor = await servers.open();
        const { reference, candidate } = servers.pair;
        const originals = path.join(reference.dataRoot, '_uploads');
        const uploads = path.join(candidate.dataRoot, '_uploads');
        const before = fs.readdirSync(originals);
        const beforeCandidate = fs.readdirSync(uploads);
        const original = Buffer.from('original lorebook');
        await visitor.same(
            {
                path: '/api/worldinfo/import',
                form: formWithFile(`${name}.lorebook`, original, { convertedData }),
            },
            status,
        );

        servers.pair.eachSide(({ userDirectory }) => {
            const file = path.join(userDirectory, 'worlds', `${name}.json`);
            if (status === 200) expect(fs.readFileSync(file, 'utf8')).toBe(convertedData);
            else expect(fs.existsSync(file)).toBe(false);
        });
        expect(fs.readdirSync(uploads)).toEqual(beforeCandidate);
        // Only the reference keeps the original when it uses the browser's conversion.
        const left = fs.readdirSync(originals).filter((file) => !before.includes(file));
        expect(left).toHaveLength(1);
        const temporary = path.join(originals, left[0]);
        expect(fs.readFileSync(temporary)).toEqual(original);
        fs.unlinkSync(temporary);
    });
});
