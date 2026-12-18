/**
 * What the routes of each file do with requests that mean something: what they answer, and what they leave in the
 * data folder. `routes.contract.js` sends every route the same few requests; the cases here are written for one
 * file of routes, before the file moves from Express to Hono.
 */
import fs from 'node:fs';
import path from 'node:path';
import { zipSync } from 'fflate';
import { beforeAll, describe, expect, test } from 'vitest';

import { REPO_ROOT } from '../util/test-server.js';
import { describePicture } from './util/describe.js';
import { usePair } from './util/pair.js';

const GOLDEN = path.join(REPO_ROOT, 'tests', 'fixtures', 'golden-data', 'default-user');

describe('the files that the interface keeps by name', () => {
    const servers = usePair({ userTemplate: GOLDEN });

    // Each of these routers saves the body it gets in a file named after its `name`. `missing` is what deleting a
    // file that is not there answers.
    test.for([{ router: 'moving-ui' }, { router: 'themes', missing: 404 }, { router: 'quick-replies', missing: 200 }])(
        '$router',
        async ({ router, missing }) => {
            const visitor = await servers.open();
            /** @type {(json: any, status: number) => Promise<any>} */
            const save = (json, status) => visitor.same({ path: `/api/${router}/save`, json }, status);

            await save({ name: 'Zoë ☂', a: [1, { b: null }], text: 'x'.repeat(5000) }, 200);
            await servers.pair.sameData();
            await save({ name: 'Zoë ☂', a: 2 }, 200);
            // A name that is no name of a file.
            await save({ name: '../up/..' }, 200);
            await save({ name: 'a/b:c*?"<>|' }, 200);
            await save({ name: 7 }, 200);
            await save({ name: '' }, 400);
            await save([], 400);
            await visitor.same(
                {
                    path: `/api/${router}/save`,
                    body: 'name=form&x[y]=1',
                    headers: { 'content-type': 'application/x-www-form-urlencoded' },
                },
                200,
            );
            await visitor.same(
                { path: `/api/${router}/save`, body: 'x', headers: { 'content-type': 'text/plain' } },
                400,
            );
            await servers.pair.sameData();

            if (missing) {
                /** @type {(json: any, status: number) => Promise<any>} */
                const remove = (json, status) => visitor.same({ path: `/api/${router}/delete`, json }, status);
                await remove({ name: 'Zoë ☂' }, 200);
                await remove({ name: 'Zoë ☂' }, missing);
                await remove({ name: '../up/..' }, 200);
                await remove({ name: 7 }, 200);
                // A name that cannot be made a text.
                await remove({ name: { toString: 1 } }, 500);
                await remove({ name: '' }, 400);
            }
        },
    );
});

/**
 * @param {string} name Name of the file
 * @param {Buffer<ArrayBuffer> | string} content What the file holds
 * @param {Record<string, string>} [fields] The other fields of the form
 * @returns {FormData} A form with a file in the field that the server reads a file from
 */
function formWithFile(name, content, fields = {}) {
    const form = new FormData();
    for (const [key, value] of Object.entries(fields)) {
        form.set(key, value);
    }
    form.set('avatar', new Blob([content]), name);
    return form;
}

describe('the pictures of personas', () => {
    const servers = usePair({ userTemplate: GOLDEN });
    const ivy = fs.readFileSync(path.join(GOLDEN, 'User Avatars', 'persona-ivy.png'));
    const wren = fs.readFileSync(path.join(GOLDEN, 'User Avatars', 'persona-wren.png'));
    const animated = fs.readFileSync(path.join(REPO_ROOT, 'tests', 'fixtures', 'pictures', 'animated.avif'));
    const upload = '/api/avatars/upload';
    const remove = '/api/avatars/delete';
    /** @type {(name: string) => import('./util/pair.js').RequestSpec} */
    const picture = (name) => ({ path: `/User%20Avatars/${name}`, describeBody: describePicture });
    /** @type {(name: string) => import('./util/pair.js').RequestSpec} */
    const thumbnail = (name) => ({ path: `/thumbnail?type=persona&file=${name}`, describeBody: describePicture });

    test('the list', async () => {
        const visitor = await servers.open();
        const list = await visitor.same({ path: '/api/avatars/get', json: {} }, 200);
        expect(list.json).toEqual(['persona-ivy.png', 'persona-wren.png']);
        expect(list.headers['content-type']).toEqual(['application/json; charset=utf-8']);
    });

    test('a picture is added, and takes the place of another', async () => {
        const visitor = await servers.open();
        await visitor.same(thumbnail('persona-ivy.png'), 200);

        // Under the name it is given, with the thumbnail of the picture that was there thrown away.
        const replaced = await visitor.same(
            { path: upload, form: formWithFile('a.png', wren, { overwrite_name: 'persona-ivy.png' }) },
            200,
        );
        expect(replaced.json).toEqual({ path: 'persona-ivy.png' });
        await visitor.same(picture('persona-ivy.png'), 200);
        await visitor.same(thumbnail('persona-ivy.png'), 200);

        // Cut as the address says, whatever kind of picture it is.
        const crop = encodeURIComponent(JSON.stringify({ x: 2, y: 3, width: 20, height: 30, want_resize: true }));
        for (const query of [`?crop=${crop}`, '?crop=no', `?crop=${crop}&crop=${crop}`, '?crop[x]=1']) {
            await visitor.same(
                { path: upload + query, form: formWithFile('a.png', ivy, { overwrite_name: 'cut.png' }) },
                200,
            );
            await visitor.same(picture('cut.png'), 200);
        }
        await visitor.same(
            { path: upload, form: formWithFile('a.avif', animated, { overwrite_name: 'moving.png' }) },
            200,
        );
        await visitor.same(picture('moving.png'), 200);

        // Under a name made of the time, which each server makes for itself.
        const named = await visitor.send({ path: upload, form: formWithFile('a.png', ivy) });
        /** @type {(body: Buffer | undefined) => string} */
        const nameIn = (body) => JSON.parse(String(body)).path;
        const names = {
            reference: nameIn(named.reference.exchange.body),
            candidate: nameIn(named.candidate.exchange.body),
        };
        expect(names.candidate).toMatch(/^\d{13}\.png$/);
        expect(names.reference).toMatch(/^\d{13}\.png$/);
        await visitor.same((side) => picture(names[side.name]), 200);
        await visitor.same((side) => ({ path: remove, json: { avatar: names[side.name] } }), 200);
    });

    test('what is no picture, and what has no file', async () => {
        const visitor = await servers.open();
        const refused = await visitor.same({ path: upload, form: formWithFile('a.png', 'no picture') }, 400);
        expect(refused.text).toBe('Is not a valid image');
        expect(refused.headers['content-type']).toEqual(['text/html; charset=utf-8']);
        const noFile = new FormData();
        noFile.set('overwrite_name', 'x.png');
        await visitor.same({ path: upload, form: noFile }, 400);
        // A name that leaves the folder is refused before the picture is read.
        await visitor.same({ path: upload, form: formWithFile('a.png', ivy, { overwrite_name: '../x.png' }) }, 400);
    });

    test('a picture is deleted', async () => {
        const visitor = await servers.open();
        await visitor.same(thumbnail('persona-wren.png'), 200);
        const deleted = await visitor.same({ path: remove, json: { avatar: 'persona-wren.png' } }, 200);
        expect(deleted.json).toEqual({ result: 'ok' });
        await visitor.same({ path: remove, json: { avatar: 'persona-wren.png' } }, 404);
        await visitor.same({ path: '/User%20Avatars/persona-wren.png' }, 404);
        await visitor.same({ path: '/thumbnail?type=persona&file=persona-wren.png' }, 404);

        await visitor.same({ path: remove, json: { avatar: '../settings.json' } }, 400);
        await visitor.same({ path: remove, json: { avatar: '..' } }, 403);
        await visitor.same({ path: remove, json: { avatar: 'a:b.png' } }, 403);
        await visitor.same({ path: remove, json: { avatar: ['a/b'] } }, 400);
        await visitor.same({ path: remove, json: { avatar: 7 } }, 500);
    });
});

describe('the pictures of personas, with the cache of the browser emptied', () => {
    const servers = usePair({ userTemplate: GOLDEN, config: { cacheBuster: { enabled: true } } });

    test('a picture that takes the place of another empties the cache', async () => {
        const visitor = await servers.open();
        const ivy = fs.readFileSync(path.join(GOLDEN, 'User Avatars', 'persona-ivy.png'));
        const form = formWithFile('a.png', ivy, { overwrite_name: 'persona-wren.png' });
        const replaced = await visitor.same({ path: '/api/avatars/upload', form }, 200);
        expect(replaced.headers['clear-site-data']).toEqual(['"cache"']);
        const added = await visitor.same({ path: '/api/avatars/upload?x', form: formWithFile('a.png', ivy) }, 200);
        expect(added.headers['clear-site-data']).toBeUndefined();
    });
});

describe('the list of the extensions', () => {
    const discover = '/api/extensions/discover';

    describe('with the extensions on', () => {
        const servers = usePair();

        test('the list, and its headers alone', async () => {
            const visitor = await servers.open();
            const list = await visitor.same({ path: discover }, 200);
            expect(list.json).toContainEqual({ type: 'system', name: 'regex' });
            expect(list.headers['content-type']).toEqual(['application/json; charset=utf-8']);
            // The headers of the list and no body. An accepted difference: its length is not among them.
            const headers = await visitor.same({ method: 'HEAD', path: discover }, 200);
            expect(headers.headers['content-type']).toEqual(list.headers['content-type']);
            expect(headers.headers['content-length']).toBeUndefined();
            expect(headers.raw.body.length).toBe(0);
            await visitor.same({ method: 'HEAD', path: '/API/Extensions/Discover/?x=1' }, 200);
            await visitor.same({ method: 'POST', path: discover, json: {} }, 404);
            await visitor.same({ method: 'HEAD', path: '/api/extensions/no-such-route' }, 404);
            await visitor.same({ method: 'HEAD', path: '/api/moving-ui/save' }, 404);
        });

        // An accepted difference: the answer has no ETag any more, so the whole list comes each time.
        test('the list, asked again by a visitor who has it', async () => {
            const visitor = await servers.open();
            const { reference } = await visitor.send({ path: discover });
            const etag = reference.exchange.headers?.find(([name]) => name.toLowerCase() === 'etag')?.[1] ?? '';
            expect(etag).toMatch(/^W\//);
            for (const method of ['GET', 'HEAD']) {
                const plain = await visitor.same({ method, path: discover }, 200);
                for (const value of [etag, '*']) {
                    const again = await visitor.same({ method, path: discover, headers: { 'if-none-match': value } });
                    expect([again.status, again.headers, again.body]).toEqual([200, plain.headers, plain.body]);
                }
            }
        });
    });

    // The router answers 404 by itself then, before it looks for a route, whatever the method. CORS is off too:
    // with it on, OPTIONS is answered before the router.
    describe('with the extensions off', () => {
        const servers = usePair({ config: { extensions: { enabled: false }, cors: { enabled: false } } });

        test.for([
            ['GET', discover],
            ['HEAD', discover],
            ['POST', discover],
            ['OPTIONS', discover],
            ['TRACE', discover],
            ['GET', '/api/extensions/no-such-route'],
            ['POST', '/api/extensions'],
        ])('%s %s', async ([method, target]) => {
            const visitor = await servers.open();
            const refused = await visitor.same({ method, path: target }, 404);
            expect(refused.headers['content-type']).toEqual(['text/plain; charset=utf-8']);
        });
    });

    describe('with CORS off', () => {
        const servers = usePair({ config: { cors: { enabled: false } } });

        test('OPTIONS names the two methods of the route', async () => {
            const visitor = await servers.open();
            const options = await visitor.same({ method: 'OPTIONS', path: discover }, 200);
            expect(options.headers.allow).toEqual(['GET,HEAD']);
        });
    });
});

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
        await visitor.same({ path: download, json: { name: 7 } }, 500);
    });

    test('a backup is deleted', async () => {
        const visitor = await servers.open();
        const name = 'chat_mira.jsonl';
        await visitor.same({ path: remove, json: { name } }, 200);
        await visitor.same({ path: remove, json: { name } }, 404);
        await servers.pair.sameData();
        await visitor.same({ path: remove, json: { name: 'settings_old.json' } }, 400);
        await visitor.same({ path: remove, json: { name: 'chat_folder.jsonl' } }, 500);
        await visitor.same({ path: remove, json: { name: 7 } }, 500);
    });
});

describe('the presets', () => {
    const servers = usePair({ userTemplate: GOLDEN });
    /** @type {(visitor: Awaited<ReturnType<typeof servers.open>>, route: string) => (json: any, status: number) => Promise<any>} */
    const to = (visitor, route) => (json, status) => visitor.same({ path: `/api/presets/${route}`, json }, status);

    test('a preset is saved, by the kind it is of', async () => {
        const visitor = await servers.open();
        const save = to(visitor, 'save');
        const preset = { temperature: 0.7, prompts: [{ identifier: 'main', content: 'Zoë ☂' }], empty: null };
        expect((await save({ apiId: 'openai', name: 'Zoë ☂', preset }, 200)).json).toEqual({ name: 'Zoë ☂' });
        await save({ apiId: 'reasoning', name: 'Thinks', preset: { prefix: '<think>', suffix: '</think>' } }, 200);
        // Over one that is there, and under a name that is no name of a file.
        await save({ apiId: 'openai', name: 'Golden Preset', preset: { a: 1 } }, 200);
        expect((await save({ apiId: 'openai', name: '../up/a:b', preset: 'a text' }, 200)).json).toEqual({
            name: '..upab',
        });
        await save({ apiId: 'openai', name: 7, preset }, 500);
        await save({ apiId: 'openai', name: '', preset }, 400);
        await save({ apiId: 'openai', name: 'x', preset: 0 }, 400);
        await save({ apiId: 'openai', name: 'x' }, 400);
        await save({ apiId: 'kobold', name: 'x', preset }, 400);
        await save({ name: 'x', preset }, 400);
        await save({}, 500);
    });

    test('a preset is deleted', async () => {
        const visitor = await servers.open();
        const remove = to(visitor, 'delete');
        await remove({ apiId: 'openai', name: 'Legacy 1.9' }, 200);
        await remove({ apiId: 'openai', name: 'Legacy 1.9' }, 404);
        await remove({ apiId: 'reasoning', name: 'Legacy 1.9' }, 404);
        await remove({ apiId: 'openai', name: '../settings' }, 404);
        await remove({ apiId: 'kobold', name: 'Legacy 1.9' }, 400);
        await remove({ apiId: 'openai', name: '' }, 400);
        await remove({ apiId: 'openai', name: 7 }, 500);
        await remove({}, 500);
    });

    test('a preset that came with the app is given again', async () => {
        const visitor = await servers.open();
        const restore = to(visitor, 'restore');
        const given = await restore({ apiId: 'openai', name: 'Default' }, 200);
        expect(given.json.isDefault).toBe(true);
        expect(given.json.preset).toHaveProperty('prompts');
        expect((await restore({ apiId: 'reasoning', name: 'DeepSeek' }, 200)).json.isDefault).toBe(true);
        // One of another kind, and one that did not come with the app.
        expect((await restore({ apiId: 'reasoning', name: 'Default' }, 200)).json).toEqual({
            isDefault: false,
            preset: {},
        });
        await restore({ apiId: 'openai', name: 'Golden Preset' }, 200);
        await restore({ apiId: 'kobold', name: 'Default' }, 200);
        await restore({ apiId: 'openai', name: 7 }, 500);
        await restore({}, 500);
    });
});

describe('the files of the user', () => {
    const servers = usePair({ userTemplate: GOLDEN });
    /** @type {(visitor: Awaited<ReturnType<typeof servers.open>>, route: string) => (json: any, status: number) => Promise<any>} */
    const to = (visitor, route) => (json, status) => visitor.same({ path: `/api/files/${route}`, json }, status);
    const data = Buffer.from('A note. Zoë ☂').toString('base64');

    test('a name is made the name of a file', async () => {
        const visitor = await servers.open();
        const clean = to(visitor, 'sanitize-filename');
        expect((await clean({ fileName: '../a:b*c?.txt' }, 200)).json).toEqual({ fileName: '..abc.txt' });
        expect((await clean({ fileName: 7 }, 200)).json).toEqual({ fileName: '7' });
        // What is no text is made one.
        await clean({}, 200);
        await clean({ fileName: null }, 200);
        await clean({ fileName: ['a', 'b'] }, 200);
        const none = await clean({ fileName: '' }, 400);
        expect(none.text).toBe('No fileName specified');
        expect(none.headers['content-type']).toEqual(['text/html; charset=utf-8']);
    });

    test('a file is kept, found and deleted', async () => {
        const visitor = await servers.open();
        const upload = to(visitor, 'upload');
        const kept = await upload({ name: 'note_1-a.txt', data }, 200);
        expect(kept.json).toEqual({ path: '/user/files/note_1-a.txt' });
        await visitor.same({ path: '/user/files/note_1-a.txt' }, 200);
        // Over the one that is there.
        await upload({ name: 'note_1-a.txt', data: Buffer.from('Another.').toString('base64') }, 200);
        await servers.pair.sameData();

        const verify = to(visitor, 'verify');
        const urls = ['/user/files/note_1-a.txt', 'user/files/gone.txt', '/user/images/x.png', '/settings.json', '..'];
        expect((await verify({ urls }, 200)).json).toEqual({
            '/user/files/note_1-a.txt': true,
            'user/files/gone.txt': false,
        });
        await verify({ urls: [] }, 200);
        expect((await verify({ urls: 'a text' }, 400)).text).toBe('No URLs specified');
        await verify({ urls: [7] }, 500);

        const remove = to(visitor, 'delete');
        await remove({ path: '/user/files/note_1-a.txt' }, 200);
        expect((await remove({ path: '/user/files/note_1-a.txt' }, 404)).text).toBe('File not found');
        expect((await remove({ path: '/settings.json' }, 400)).text).toBe('Invalid path');
        await remove({ path: '/user/files/../../settings.json' }, 400);
        expect((await remove({}, 400)).text).toBe('No path specified');
        await remove({ path: 7 }, 500);
        // The folder itself.
        await remove({ path: '/user/files' }, 500);
    });

    test('a file that may not be kept', async () => {
        const visitor = await servers.open();
        const upload = to(visitor, 'upload');
        expect((await upload({ data }, 400)).text).toBe('No upload name specified');
        expect((await upload({ name: 'a.txt' }, 400)).text).toBe('No upload data specified');
        expect((await upload({ name: 'a b.txt', data }, 400)).text).toContain('Illegal character');
        expect((await upload({ name: 'a.EXE', data }, 400)).text).toBe('Forbidden file extension.');
        await upload({ name: '.hidden', data }, 400);
        await upload({ name: 'con', data }, 400);
        await upload({ name: '../a.txt', data }, 400);
        await upload({ name: 7, data }, 500);
        // What is no base64 is kept as what it decodes to, and a number as it is written.
        await upload({ name: 'odd.txt', data: 'not base64 ☂' }, 200);
        await upload({ name: 'number.txt', data: 7 }, 200);
    });
});

describe('the worlds', () => {
    const servers = usePair({ userTemplate: GOLDEN });
    /** @type {(visitor: Awaited<ReturnType<typeof servers.open>>, route: string) => (json: any, status: number) => Promise<any>} */
    const to = (visitor, route) => (json, status) => visitor.same({ path: `/api/worldinfo/${route}`, json }, status);
    const world = { entries: { 0: { uid: 0, key: ['Zoë ☂'], content: 'A town.' } }, name: 'Named inside' };

    // Files that the app does not write, put there by hand: the routes read whatever JSON a file holds.
    beforeAll(() => {
        servers.pair.eachSide((side) => {
            const folder = path.join(side.userDirectory, 'worlds');
            fs.writeFileSync(path.join(folder, 'Broken.json'), '{"entries":');
            fs.writeFileSync(path.join(folder, 'A list.json'), '[1,"two",null]');
            fs.writeFileSync(path.join(folder, 'Capitals.JSON'), '{}');
            fs.writeFileSync(path.join(folder, 'A text.json'), '"<b>text</b>"');
            fs.writeFileSync(path.join(folder, 'Nothing.json'), 'null');
            fs.writeFileSync(path.join(folder, 'True.json'), 'true');
            fs.writeFileSync(path.join(folder, 'A number.json'), '404');
            fs.writeFileSync(path.join(folder, 'Named.json'), JSON.stringify({ ...world, extensions: 'no object' }));
            fs.writeFileSync(path.join(folder, 'note.txt'), 'No world.');
            fs.mkdirSync(path.join(folder, 'A folder.json'));
        });
    });

    test('the list', async () => {
        const visitor = await servers.open();
        const list = await to(visitor, 'list')({}, 200);
        expect(list.json).toContainEqual({ file_id: 'Named', name: 'Named inside', extensions: {} });
        expect(list.json).toContainEqual({ file_id: 'Broken', name: 'Broken', extensions: {} });
        expect(list.json).toContainEqual({ file_id: 'Capitals', name: 'Capitals', extensions: {} });
        expect(list.json.map((/** @type {{ file_id: string }} */ file) => file.file_id)).not.toContain('note');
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
        await get({}, 400);
        await visitor.same({ method: 'POST', path: '/api/worldinfo/get' }, 400);
    });

    test('a world is saved and deleted', async () => {
        const visitor = await servers.open();
        const edit = to(visitor, 'edit');
        expect((await edit({ name: 'Zoë ☂', data: world }, 200)).json).toEqual({ ok: true });
        await edit({ name: 'Old Atlas', data: { entries: {} } }, 200);
        await edit({ name: '../up/a:b', data: world }, 200);
        await servers.pair.sameData();
        expect((await edit({ data: world }, 400)).text).toBe('World file must have a name');
        expect((await edit({ name: 'x', data: { no: 'entries' } }, 400)).text).toBe('Is not a valid world info file');
        await edit({ name: 'x', data: 'entries' }, 400);
        await edit({ name: 'x' }, 400);
        // A list has `entries`, as every list: it is kept.
        await edit({ name: 'Kept list', data: [1] }, 200);

        const remove = to(visitor, 'delete');
        await remove({ name: 'Zoë ☂' }, 200);
        // One that is not there is a failure of the server.
        await remove({ name: 'Zoë ☂' }, 500);
        await remove({ name: 'A folder' }, 500);
        await remove({}, 400);
    });

    test('a world is brought in from a file', async () => {
        const visitor = await servers.open();
        const bring = '/api/worldinfo/import';
        const content = JSON.stringify(world);
        const brought = await visitor.same({ path: bring, form: formWithFile('Brought ☂.json', content) }, 200);
        expect(brought.json).toEqual({ name: 'Brought ☂' });
        // The name of the file, whatever its extension and its folder; and what the browser converted, in place
        // of the file.
        await visitor.same({ path: bring, form: formWithFile('../a/Card.png', content) }, 200);
        const converted = JSON.stringify({ entries: {}, converted: true });
        await visitor.same(
            { path: bring, form: formWithFile('Converted.lorebook', 'no JSON', { convertedData: converted }) },
            200,
        );

        const refused = await visitor.same({ path: bring, form: formWithFile('x.json', '{"no":"entries"}') }, 400);
        expect(refused.text).toBe('Is not a valid world info file');
        await visitor.same({ path: bring, form: formWithFile('x.json', 'no JSON') }, 400);
        await visitor.same({ path: bring, form: formWithFile('x.json', '"entries"') }, 400);
        // A file with no name before its extension gets its extension as its name.
        expect((await visitor.same({ path: bring, form: formWithFile('.json', content) }, 200)).json).toEqual({
            name: '.json',
        });
        await visitor.same({ path: bring, json: { convertedData: content } }, 400);
        const none = new FormData();
        none.set('convertedData', content);
        await visitor.same({ path: bring, form: none }, 400);
    });
});

describe('the pictures and other media of the user', () => {
    const servers = usePair({ userTemplate: GOLDEN });
    /** @type {(visitor: Awaited<ReturnType<typeof servers.open>>, route: string) => (json: any, status: number) => Promise<any>} */
    const to = (visitor, route) => (json, status) => visitor.same({ path: `/api/images/${route}`, json }, status);
    const image = fs.readFileSync(path.join(GOLDEN, 'user', 'images', 'Mira', 'sketch.png')).toString('base64');

    test('a file is kept, under its name or the time', async () => {
        const visitor = await servers.open();
        const upload = to(visitor, 'upload');
        const kept = await upload({ image, format: 'png', filename: 'first.jpeg', ch_name: 'Zoë ☂' }, 200);
        expect(kept.json).toEqual({ path: '/user/images/Zoë ☂/first.png' });
        expect(kept.headers['content-type']).toEqual(['application/json; charset=utf-8']);
        // With no name it is named after the time, and with no character it is kept beside the folders.
        await upload({ image, format: 'webp' }, 200);
        await upload({ image, format: 'mp4', filename: '../up/a:b.c.d', ch_name: '../Mira' }, 200);
        // What is no base64 is kept as what it decodes to.
        await upload({ image: 'not base64 ☂', format: 'gif', filename: 'odd' }, 200);
        await servers.pair.sameData();

        expect((await upload({ format: 'png' }, 400)).json).toEqual({ error: 'No image data provided' });
        expect((await upload({ image }, 400)).json).toEqual({ error: 'Invalid image format' });
        await upload({ image, format: 'exe' }, 400);
        await upload({ image, format: 'PNG' }, 400);
        await upload({}, 400);
        await visitor.same({ method: 'POST', path: '/api/images/upload' }, 400);
        expect((await upload({ image: 7, format: 'png' }, 500)).json).toEqual({ error: 'Failed to save the image' });
        await upload({ image, format: 'png', filename: 7 }, 500);
        await upload({ image, format: 'png', ch_name: 7 }, 500);
    });

    test('the files of a folder, by kind and in order', async () => {
        const visitor = await servers.open();
        const upload = to(visitor, 'upload');
        for (const [filename, format] of [
            ['b', 'png'],
            ['a', 'mp4'],
            ['c', 'mp3'],
            ['A', 'gif'],
        ]) {
            await upload({ image, format, filename, ch_name: 'Mixed' }, 200);
        }
        // The order by date is the one of these times, not of how fast the files were written.
        servers.pair.eachSide((side) => {
            const folder = path.join(side.userDirectory, 'user', 'images', 'Mixed');
            fs.utimesSync(path.join(folder, 'b.png'), 1_700_000_000, 1_700_000_000);
            fs.utimesSync(path.join(folder, 'A.gif'), 1_700_000_100, 1_700_000_100);
        });

        const list = to(visitor, 'list');
        expect((await list({ folder: 'Mira' }, 200)).json).toEqual(['sketch.png']);
        expect((await list({ folder: 'Mixed' }, 200)).json).toEqual(['b.png', 'A.gif']);
        expect((await list({ folder: 'Mixed', sortOrder: 'desc' }, 200)).json).toEqual(['A.gif', 'b.png']);
        expect((await list({ folder: 'Mixed', sortField: 'name' }, 200)).json).toEqual(['A.gif', 'b.png']);
        expect((await list({ folder: 'Mixed', type: 2 }, 200)).json).toEqual(['a.mp4']);
        expect((await list({ folder: 'Mixed', type: '4' }, 200)).json).toEqual(['c.mp3']);
        expect((await list({ folder: 'Mixed', type: 7, sortField: 'name' }, 200)).json).toHaveLength(4);
        // A folder that is not there is made, and the name of a folder is cleaned.
        expect((await list({ folder: 'New ☂' }, 200)).json).toEqual([]);
        await list({ folder: '../Mixed' }, 200);
        await servers.pair.sameData();

        expect((await list({}, 400)).json).toEqual({ error: 'No folder specified' });
        await list({ folder: '' }, 400);
        await visitor.same({ method: 'POST', path: '/api/images/list' }, 400);
        expect((await list({ folder: 7 }, 500)).json).toEqual({ error: 'Unable to retrieve files' });
        await visitor.same({ path: '/api/images/list' }, 404);
    });

    test('the folder of a list may be in the address', async () => {
        const visitor = await servers.open();
        /** @type {(address: string, status: number, json?: any) => Promise<any>} */
        const list = (address, status, json = {}) => visitor.same({ path: `/api/images/${address}`, json }, status);
        expect((await list('list/Mira', 200)).json).toEqual(['sketch.png']);
        expect((await list('list/Mira/', 200)).json).toEqual(['sketch.png']);
        await visitor.same({ method: 'POST', path: '/api/images/list/Mira' }, 200);
        // The folder keeps its capitals, whatever those of the rest of the address, and is decoded.
        expect((await list('LIST/Upper%20Case%20%E2%98%82', 200)).json).toEqual([]);
        await list('list/a%2Fb', 200);
        await list('list/..', 200);
        await list('list/Mira?folder=Other', 200);
        await servers.pair.sameData();
        const folders = await to(visitor, 'folders')({}, 200);
        expect(folders.json).toContain('Upper Case ☂');
        expect(folders.json).toContain('ab');

        const twice = await list('list/Mira', 400, { folder: 'Mira' });
        expect(twice.json).toEqual({ error: 'Folder specified in both URL and body' });
        // Not decoded twice, and what cannot be decoded is refused.
        await list('list/100%2525', 200);
        await list('list/%E0%A4%A', 400);
        // An accepted difference: Express refused it whatever the method, before it looked for a route.
        await visitor.same({ path: '/api/images/list/%E0%A4%A' }, 404);
        await list('list//', 404);
        await list('list/Mira//', 404);
        await list('list/Mira/sketch.png', 404);
        await list('list/', 400);
    });

    test('the folders, and a file that is deleted', async () => {
        const visitor = await servers.open();
        const folders = await to(visitor, 'folders')({}, 200);
        expect(folders.json).toContain('Mira');
        await to(visitor, 'upload')({ image, format: 'png', filename: 'gone', ch_name: 'Mira' }, 200);

        const remove = to(visitor, 'delete');
        const done = await remove({ path: '/user/images/Mira/gone.png' }, 200);
        expect(done.text).toBe('OK');
        expect((await remove({ path: '/user/images/Mira/gone.png' }, 404)).text).toBe('File not found');
        expect((await remove({ path: '/user/files/note.txt' }, 400)).text).toBe('Invalid path');
        await remove({ path: '/user/images/../../settings.json' }, 400);
        await remove({ path: 'user/images/Mira/sketch.png' }, 200);
        expect((await remove({}, 400)).text).toBe('No path specified');
        await remove({ path: 7 }, 500);
        // A folder, and the folder of all of them.
        await remove({ path: '/user/images/Mira' }, 500);
        await remove({ path: '/user/images' }, 500);
    });
});

describe('the backgrounds', () => {
    const servers = usePair({ userTemplate: GOLDEN });
    /** @type {(visitor: Awaited<ReturnType<typeof servers.open>>, route: string) => (json: any, status: number) => Promise<any>} */
    const to = (visitor, route) => (json, status) => visitor.same({ path: `/api/backgrounds/${route}`, json }, status);
    const ivy = fs.readFileSync(path.join(GOLDEN, 'User Avatars', 'persona-ivy.png'));
    const wren = fs.readFileSync(path.join(GOLDEN, 'User Avatars', 'persona-wren.png'));
    const animated = fs.readFileSync(path.join(REPO_ROOT, 'tests', 'fixtures', 'pictures', 'animated.avif'));
    const upload = '/api/backgrounds/upload';
    /** @type {(name: string) => import('./util/pair.js').RequestSpec} */
    const thumbnail = (name) => ({ path: `/thumbnail?type=bg&file=${name}`, describeBody: describePicture });

    test('a background is added and listed', async () => {
        const visitor = await servers.open();
        const added = await visitor.same({ path: upload, form: formWithFile('Zoë ☂.png', ivy) }, 200);
        expect(added.text).toBe('Zoë ☂.png');
        expect(added.headers['content-type']).toEqual(['text/html; charset=utf-8']);
        // Under its name alone, cleaned, whatever folder the browser says it is from.
        const moving = await visitor.same({ path: upload, form: formWithFile('../up/a:b.avif', animated) }, 200);
        expect(moving.text).toBe('ab.avif');

        const all = await to(visitor, 'all')({}, 200);
        expect(all.json.images).toContainEqual({ filename: 'Zoë ☂.png', isAnimated: false });
        expect(all.json.images).toContainEqual({ filename: 'ab.avif', isAnimated: false });
        expect(all.json.config).toEqual({ width: 160, height: 90 });
        expect(all.headers['content-type']).toEqual(['application/json; charset=utf-8']);

        // Over the one that is there, whose thumbnail is thrown away.
        await visitor.same(thumbnail('Zo%C3%AB%20%E2%98%82.png'), 200);
        await visitor.same({ path: upload, form: formWithFile('Zoë ☂.png', wren) }, 200);
        await visitor.same(thumbnail('Zo%C3%AB%20%E2%98%82.png'), 200);

        // With no file, and with a file in a field the server does not read a file from.
        expect((await visitor.same({ path: upload, form: new FormData() }, 400)).text).toBe('Bad Request');
        await visitor.same({ path: upload, json: { avatar: 'a.png' } }, 400);
        await visitor.same({ method: 'POST', path: upload }, 400);
    });

    test('the folders of the backgrounds', async () => {
        const visitor = await servers.open();
        const none = await to(visitor, 'folders')({}, 200);
        expect(none.json).toEqual({ folders: [], imageFolderMap: {} });

        await visitor.same({ path: upload, form: formWithFile('in a folder.png', ivy) }, 200);
        const made = await visitor.send({ path: '/api/image-metadata/folders/create', json: { name: 'Night ☂' } });
        /** @type {(body: Buffer | undefined) => string} */
        const idIn = (body) => JSON.parse(String(body)).id;
        const ids = { reference: idIn(made.reference.exchange.body), candidate: idIn(made.candidate.exchange.body) };
        await visitor.same(
            (side) => ({
                path: '/api/image-metadata/folders/assign',
                json: { paths: ['backgrounds/in a folder.png'], id: ids[side.name] },
            }),
            200,
        );
        const some = await visitor.send({ path: '/api/backgrounds/folders', json: {} });
        for (const side of /** @type {const} */ (['reference', 'candidate'])) {
            const answer = JSON.parse(String(some[side].exchange.body));
            expect(answer.imageFolderMap).toEqual({ 'in a folder.png': [ids[side]] });
            expect(answer.folders).toHaveLength(1);
        }
        await to(visitor, 'folders')({}, 200);
    });

    test('a background is renamed and deleted', async () => {
        const visitor = await servers.open();
        await visitor.same({ path: upload, form: formWithFile('Old name.png', ivy) }, 200);
        await visitor.same({ path: upload, form: formWithFile('Other.png', wren) }, 200);
        await visitor.same(thumbnail('Old%20name.png'), 200);

        const rename = to(visitor, 'rename');
        const renamed = await rename({ old_bg: 'Old name.png', new_bg: 'New name ☂.png' }, 200);
        expect(renamed.text).toBe('ok');
        expect(renamed.headers['content-type']).toEqual(['text/html; charset=utf-8']);
        await visitor.same({ path: '/thumbnail?type=bg&file=Old%20name.png' }, 404);
        await visitor.same({ path: '/backgrounds/New%20name%20%E2%98%82.png' }, 200);
        await servers.pair.sameData();
        // One that is not there, a name that is taken, and names that are cleaned.
        expect((await rename({ old_bg: 'Old name.png', new_bg: 'x.png' }, 400)).text).toBe('Bad Request');
        await rename({ old_bg: 'New name ☂.png', new_bg: 'Other.png' }, 400);
        await rename({ old_bg: 'Other.png', new_bg: '../up/a:b.png' }, 200);
        await rename({ old_bg: 'x.png' }, 500);

        const remove = to(visitor, 'delete');
        await visitor.same(thumbnail('New%20name%20%E2%98%82.png'), 200);
        const removed = await remove({ bg: 'New name ☂.png' }, 200);
        expect(removed.text).toBe('ok');
        await visitor.same({ path: '/thumbnail?type=bg&file=New%20name%20%E2%98%82.png' }, 404);
        await servers.pair.sameData();
        expect((await remove({ bg: 'New name ☂.png' }, 400)).text).toBe('Bad Request');
        // A name with a folder in it, and a name that is not a clean one.
        await remove({ bg: 'a/b.png' }, 400);
        expect((await remove({ bg: 'a:b.png' }, 403)).text).toBe('Forbidden');
        await remove({ bg: '..' }, 403);
        await remove({}, 500);
        await remove({ bg: 7 }, 500);
        const all = await to(visitor, 'all')({}, 200);
        expect(all.json.images.map((/** @type {{ filename: string }} */ image) => image.filename)).toContain(
            '..upab.png',
        );
    });
});

describe('the thumbnails', () => {
    const servers = usePair({ userTemplate: GOLDEN });
    const ivy = fs.readFileSync(path.join(GOLDEN, 'User Avatars', 'persona-ivy.png'));
    const animated = fs.readFileSync(path.join(REPO_ROOT, 'tests', 'fixtures', 'pictures', 'animated.avif'));
    const firefox = 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0';
    const later = new Date(Date.now() + 86_400_000).toUTCString();
    /** @type {(query: string, more?: Partial<import('./util/pair.js').RequestSpec>) => import('./util/pair.js').RequestSpec} */
    const made = (query, more = {}) => ({ path: `/thumbnail?${query}`, describeBody: describePicture, ...more });
    /** @type {(visitor: Awaited<ReturnType<typeof servers.open>>, name: string, content: Buffer<ArrayBuffer> | string) => Promise<any>} */
    const addBackground = (visitor, name, content) =>
        visitor.same({ path: '/api/backgrounds/upload', form: formWithFile(name, content) }, 200);

    test('a thumbnail is made for each kind of picture, and sent as a file is', async () => {
        const visitor = await servers.open();
        const first = await visitor.same(made('type=avatar&file=Mira.png'), 200);
        expect(first.headers['content-type']).toEqual(['image/png']);
        expect(first.headers.etag).toHaveLength(1);
        expect(first.headers['cache-control']).toEqual(['public, max-age=0']);
        // The one that was made is sent again; nothing is sent to who has it; and a part is sent to who asks for one.
        await visitor.same(made('type=avatar&file=Mira.png'), 200);
        await visitor.same(
            { path: '/thumbnail?type=avatar&file=Mira.png', headers: { 'if-modified-since': later } },
            304,
        );
        await visitor.same({ method: 'HEAD', path: '/thumbnail?type=avatar&file=Mira.png' }, 200);
        await visitor.same(made('type=persona&file=persona-ivy.png'), 200);
        await visitor.same(made('file=Zo%C3%AB.png&type=avatar&other=1'), 200);
        await addBackground(visitor, 'Zoë ☂.png', ivy);
        await addBackground(visitor, '.hidden.png', ivy);
        await visitor.same(made('type=bg&file=Zo%C3%AB%20%E2%98%82.png'), 200);
        await visitor.same(made('type=bg&file=.hidden.png'), 200);
        // Whatever the capitals of the address, and with a slash at its end.
        await visitor.same(
            { ...made('type=avatar&file=Mira.png'), path: '/THUMBNAIL/?type=avatar&file=Mira.png' },
            200,
        );

        // Firefox is told not to keep it.
        const kept = await visitor.same(made('type=avatar&file=Mira.png', { headers: { 'user-agent': firefox } }), 200);
        expect(kept.headers['cache-control']).toEqual(['must-understand, no-store']);
    });

    test('a file that gets no thumbnail is sent as it is', async () => {
        const visitor = await servers.open();
        // An animation by its name, an animation by what it holds, and a file that is no picture.
        await addBackground(visitor, 'by name.gif', ivy);
        await addBackground(visitor, 'moving.png', animated);
        await addBackground(visitor, 'no picture.png', 'Zoë ☂, and no picture.');
        const byName = await visitor.same({ path: '/thumbnail?type=bg&file=by%20name.gif' }, 200);
        expect(byName.headers['content-type']).toEqual(['image/gif']);
        await visitor.same({ path: '/thumbnail?type=bg&file=moving.png' }, 200);
        const noPicture = await visitor.same({ path: '/thumbnail?type=bg&file=no%20picture.png' }, 200);
        expect(noPicture.text).toBe('Zoë ☂, and no picture.');
        const part = await visitor.same(
            { path: '/thumbnail?type=bg&file=no%20picture.png', headers: { range: 'bytes=4-8' } },
            206,
        );
        expect(part.headers['content-range']).toEqual(['bytes 4-8/25']);
        await visitor.same({ path: '/thumbnail?type=bg&file=no%20picture.png', headers: { range: 'bytes=99-' } }, 416);
        await visitor.same(
            { path: '/thumbnail?type=bg&file=by%20name.gif', headers: { 'if-modified-since': later } },
            304,
        );
        const kept = await visitor.same(
            { path: '/thumbnail?type=bg&file=by%20name.gif', headers: { 'user-agent': firefox } },
            200,
        );
        expect(kept.headers['cache-control']).toEqual(['must-understand, no-store']);

        expect((await visitor.same({ path: '/thumbnail?type=bg&file=gone.png' }, 404)).text).toBe('Not Found');
        await visitor.same({ path: '/thumbnail?type=avatar&file=gone.gif' }, 404);
        // A folder that has the name of a picture.
        await visitor.same({ path: '/thumbnail?type=avatar&file=Mira' }, 404);
    });

    test('a thumbnail that is asked for wrongly', async () => {
        const visitor = await servers.open();
        for (const query of [
            '',
            'type=avatar',
            'file=Mira.png',
            'type=other&file=Mira.png',
            'type=AVATAR&file=Mira.png',
            'type=avatar&file=Mira.png&file=Cora.png',
            'type[]=avatar&file=Mira.png',
            'type=avatar&file[name]=Mira.png',
        ]) {
            expect((await visitor.same({ path: `/thumbnail?${query}` }, 400)).text).toBe('Bad Request');
        }
        for (const file of ['../settings.json', '..', 'a%2Fb.png', 'a:b.png', '']) {
            // With no name it is the folder that would be sent, which fails.
            await visitor.same({ path: `/thumbnail?type=avatar&file=${file}` }, file === '' ? 500 : 403);
        }
        await visitor.same({ path: '/thumbnail/Mira.png?type=avatar&file=Mira.png' }, 404);
        // Slashes after the address: Express takes one with the address, and one more is still the route.
        await visitor.same(made('type=avatar&file=Mira.png', { path: '/thumbnail//?type=avatar&file=Mira.png' }), 200);
        await visitor.same({ path: '/thumbnail///?type=avatar&file=Mira.png' }, 404);
        // An accepted difference: a refusal that is asked for with HEAD has no length.
        const refused = await visitor.same({ method: 'HEAD', path: '/thumbnail?type=other&file=Mira.png' }, 400);
        expect(refused.headers['content-length']).toBeUndefined();
        await visitor.same({ method: 'POST', path: '/thumbnail?type=avatar&file=Mira.png' }, 404);
    });
});

describe('the groups', () => {
    const servers = usePair({ userTemplate: GOLDEN });
    /** @type {(visitor: Awaited<ReturnType<typeof servers.open>>, route: string) => (json: any, status: number) => Promise<any>} */
    const to = (visitor, route) => (json, status) => visitor.same({ path: `/api/groups/${route}`, json }, status);
    /** @type {(group: { id: string }) => string} */
    const idOf = (group) => group.id;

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
        const all = await to(visitor, 'all')({}, 200);
        const ids = all.json.map(idOf);
        expect(ids).toContain('1650000000000');
        expect(ids).not.toContain('Capitals');
        const crew = all.json.find((/** @type {{ id: string }} */ group) => group.id === '1650000000000');
        expect(crew.chat_size).toBeGreaterThan(0);
        expect(crew.date_last_chat).toBeGreaterThan(0);
        expect(crew.create_date).toBeTypeOf('string');
        expect(all.headers['content-type']).toEqual(['application/json; charset=utf-8']);
    });

    test('a group is made', async () => {
        const visitor = await servers.open();
        const create = to(visitor, 'create');
        const plain = await create({}, 200);
        expect(plain.json).toMatchObject({ name: 'New Group', members: [], auto_mode_delay: 5 });
        expect(plain.json.chats).toEqual([plain.json.id]);
        // Each server names it after the time: another request between two groups keeps their names apart.
        await to(visitor, 'all')({}, 200);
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
        await to(visitor, 'all')({}, 200);
        await visitor.same({ method: 'POST', path: '/api/groups/create' }, 200);
        await to(visitor, 'all')({}, 200);
        await create([1, 2], 200);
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
        expect((await edit({ name: 'No id' }, 400)).text).toBe('Bad Request');
        await edit({ id: '' }, 400);
        await edit({ id: 'a/b' }, 400);
        await edit({ id: ['a/b'] }, 400);
        await edit([1, 2], 400);
        await visitor.same({ method: 'POST', path: '/api/groups/edit' }, 400);

        const remove = to(visitor, 'delete');
        expect((await remove({ id: '1650000000000' }, 200)).json).toEqual({ ok: true });
        // One that is not there, one whose file cannot be read, and one whose chats are another's.
        await remove({ id: '1650000000000' }, 200);
        await remove({ id: 'Broken' }, 200);
        await remove({ id: 'New by edit' }, 200);
        await servers.pair.sameData();
        await remove({ id: 'A folder' }, 500);
        await remove({}, 400);
        await remove({ id: '../settings' }, 400);
        await visitor.same({ method: 'POST', path: '/api/groups/delete' }, 400);
        const left = await to(visitor, 'all')({}, 200);
        expect(left.json.map(idOf)).not.toContain('1650000000000');
    });
});

describe('the sprites of the characters', () => {
    const servers = usePair({ userTemplate: GOLDEN });
    const joy = fs.readFileSync(path.join(GOLDEN, 'characters', 'Mira', 'joy.png'));
    const ivy = fs.readFileSync(path.join(GOLDEN, 'User Avatars', 'persona-ivy.png'));
    /** @type {(visitor: Awaited<ReturnType<typeof servers.open>>, name: string) => Promise<any>} */
    const get = (visitor, name) => visitor.same({ path: `/api/sprites/get?name=${name}` }, 200);

    /**
     * Gives the sprites of a folder the same time on both servers: the list gives the time of each file.
     * @param {string} folder Folder of the sprites, under the one of the characters
     */
    function settleTimes(folder) {
        servers.pair.eachSide((side) => {
            const sprites = path.join(side.userDirectory, 'characters', folder);
            for (const file of fs.readdirSync(sprites, { withFileTypes: true })) {
                if (file.isFile()) fs.utimesSync(path.join(sprites, file.name), 1_700_000_000, 1_700_000_000);
            }
        });
    }

    test('the list of the sprites of a character', async () => {
        const visitor = await servers.open();
        servers.pair.eachSide((side) => {
            const sprites = path.join(side.userDirectory, 'characters', 'Mira');
            for (const name of ['joy-1.png', 'joy.expressive.webp', 'SAD.PNG', 'note.txt', 'no extension']) {
                fs.writeFileSync(path.join(sprites, name), joy);
            }
            fs.mkdirSync(path.join(sprites, 'alt ☂'));
            fs.writeFileSync(path.join(sprites, 'alt ☂', 'anger.png'), joy);
        });
        settleTimes('Mira');
        settleTimes('Mira/alt ☂');

        const list = await get(visitor, 'Mira');
        expect(list.json).toContainEqual({ label: 'joy', path: '/characters/Mira/joy.png?t=20231114221320' });
        expect(list.json).toContainEqual({
            label: 'joy',
            path: '/characters/Mira/joy.expressive.webp?t=20231114221320',
        });
        expect(list.json).toContainEqual({ label: 'sad', path: '/characters/Mira/SAD.PNG?t=20231114221320' });
        expect(list.json).toHaveLength(4);
        expect(list.headers['content-type']).toEqual(['application/json; charset=utf-8']);
        const inFolder = await get(visitor, 'Mira/alt%20%E2%98%82');
        expect(inFolder.json).toEqual([{ label: 'anger', path: '/characters/Mira/alt ☂/anger.png?t=20231114221320' }]);
        await get(visitor, 'Mira/alt%20%E2%98%82/deeper');

        // What names no folder of sprites is an empty list. Two names are one, with a comma between them.
        for (const name of ['Gone', 'Mira&name=']) {
            await get(visitor, name);
        }
        expect((await visitor.same({ path: '/api/sprites/get' }, 200)).json).toEqual([]);
        await visitor.same({ path: '/api/sprites/get?name[x]=Mira' }, 200);
        await visitor.same({ method: 'HEAD', path: '/api/sprites/get?name=Mira' }, 200);
    });

    test('a sprite is added and deleted', async () => {
        const visitor = await servers.open();
        const upload = '/api/sprites/upload';
        /** @type {(fields: Record<string, string>, file?: string) => import('./util/pair.js').RequestSpec} */
        const sprite = (fields, file = 'a.png') => ({ path: upload, form: formWithFile(file, ivy, fields) });
        const added = await visitor.same(sprite({ name: 'Zoë ☂', label: 'joy' }), 200);
        expect(added.json).toEqual({ ok: true });
        // In place of the one of that name, whatever kind of picture it was; and in a folder of the character.
        await visitor.same(sprite({ name: 'Zoë ☂', label: 'joy' }, 'b.WEBP'), 200);
        await visitor.same(sprite({ name: 'Zoë ☂', label: 'joy', spriteName: 'joy-2' }), 200);
        await visitor.same(sprite({ name: 'Zoë ☂/alt', label: 'sad', spriteName: '../up:a' }, 'no extension'), 200);
        await servers.pair.sameData();
        settleTimes('Zoë ☂');
        expect((await get(visitor, 'Zo%C3%AB%20%E2%98%82')).json).toHaveLength(2);

        expect((await visitor.same(sprite({ name: 'Zoë ☂' }), 400)).text).toBe('Bad Request');
        await visitor.same(sprite({ label: 'joy', name: '..' }), 400);
        await visitor.same(sprite({ label: 'joy', name: 'a/..' }), 400);
        await visitor.same(sprite({ label: 'joy', name: 'Mira.png' }), 404);
        // With no name the folder is named after the text that stands for nothing.
        await visitor.same(sprite({ label: 'joy' }), 200);
        const noFile = new FormData();
        noFile.set('name', 'Mira');
        noFile.set('label', 'joy');
        await visitor.same({ path: upload, form: noFile }, 400);
        await visitor.same({ path: upload, json: { name: 'Mira', label: 'joy' } }, 400);

        /** @type {(json: any, status: number) => Promise<any>} */
        const remove = (json, status) => visitor.same({ path: '/api/sprites/delete', json }, status);
        expect((await remove({ name: 'Zoë ☂', label: 'joy' }, 200)).text).toBe('OK');
        await remove({ name: 'Zoë ☂', label: 'joy' }, 200);
        await remove({ name: 'Zoë ☂', label: 'no such', spriteName: 'joy-2' }, 200);
        await remove({ name: 'Zoë ☂/alt', spriteName: '..upa' }, 200);
        await servers.pair.sameData();
        await remove({ name: 'Gone', label: 'joy' }, 404);
        await remove({ name: 'Mira.png', label: 'joy' }, 404);
        await remove({ name: '..', label: 'joy' }, 404);
        await remove({ name: 'Mira' }, 400);
        await remove({ name: '', label: 'joy' }, 400);
        // With no name, the folder that an upload with no name made.
        await remove({ label: 'joy' }, 200);
        await remove({ name: 'Mira', label: 7 }, 200);
        await visitor.same({ method: 'POST', path: '/api/sprites/delete' }, 400);
    });

    test('the address of a sprite whose names hold what breaks an address', async () => {
        const visitor = await servers.open();
        const files = [['joy-#3 100%.png', 'joy-%233 100%25.png']];
        // Windows forbids question marks and treats backslashes as path separators.
        if (path.sep === '/') {
            files.push(['sad?.png', 'sad%3F.png'], ['anger\\x.png', 'anger%5Cx.png']);
        }
        servers.pair.eachSide((side) => {
            const folder = path.join(side.userDirectory, 'characters', 'Mira', 'Set #2 50%');
            fs.mkdirSync(folder, { recursive: true });
            for (const [name] of files) {
                fs.writeFileSync(path.join(folder, name), joy);
            }
        });
        settleTimes('Mira/Set #2 50%');

        // An accepted difference: the reference gave the names as they are.
        const list = await get(visitor, 'Mira%2FSet%20%232%2050%25');
        /** @type {string[]} */
        const addresses = list.json.map((/** @type {{ path: string }} */ sprite) => sprite.path);
        for (const [, escaped] of files) {
            expect(addresses).toContain(`/characters/Mira/Set %232 50%25/${escaped}?t=20231114221320`);
        }
        // Each leads to its file, as a browser asks for it.
        for (const address of addresses) {
            const { pathname, search } = new URL(address, 'http://localhost');
            await visitor.same({ path: pathname + search }, 200);
        }
    });

    test('the sprites of an archive are added', async () => {
        const visitor = await servers.open();
        const upload = '/api/sprites/upload-zip';
        const archive = Buffer.from(
            zipSync({
                'joy.webp': ivy,
                'folder/sad ☂.webp': joy,
                '__MACOSX/hidden.png': joy,
                'note.txt': joy,
            }),
        );
        // In place of the ones of the same names, whatever kind of picture they were.
        const added = await visitor.same(
            { path: upload, form: formWithFile('pack.zip', archive, { name: 'Mira' }) },
            200,
        );
        expect(added.json).toEqual({ ok: true, count: 2 });
        await visitor.same({ path: upload, form: formWithFile('pack.zip', archive, { name: 'New/alt' }) }, 200);
        const empty = Buffer.from(zipSync({ 'note.txt': joy }));
        const none = await visitor.same({ path: upload, form: formWithFile('a.zip', empty, { name: 'Empty' }) }, 200);
        expect(none.json).toEqual({ ok: true, count: 0 });
        await servers.pair.sameData();

        // What is no archive, and an archive with a file that leaves its folder.
        await visitor.same({ path: upload, form: formWithFile('no archive.zip', 'no archive', { name: 'Mira' }) }, 500);
        const leaving = Buffer.from(zipSync({ 'first.png': joy, 'folder/../up.png': joy }));
        await visitor.same({ path: upload, form: formWithFile('a.zip', leaving, { name: 'Leaving' }) }, 500);
        await visitor.same({ path: upload, form: formWithFile('pack.zip', archive, { name: '..' }) }, 400);
        await visitor.same({ path: upload, form: formWithFile('pack.zip', archive, { name: 'Mira.png' }) }, 404);
        await visitor.same({ path: upload, form: formWithFile('pack.zip', archive) }, 200);
        await visitor.same({ path: upload, json: { name: 'Mira' } }, 400);
    });
});

describe('the settings', () => {
    const servers = usePair({ userTemplate: GOLDEN });
    /** @type {(visitor: ReturnType<typeof servers.visitor>, route: string) => (json: any, status: number) => Promise<import('./util/pair.js').Answer>} */
    const to = (visitor, route) => (json, status) => visitor.same({ path: `/api/settings/${route}`, json }, status);
    /** @type {(side: { userDirectory: string }) => string} */
    const backups = (side) => path.join(side.userDirectory, 'backups');
    /**
     * @param {{ userDirectory: string }} side
     * @returns {string[]} Settings snapshots made by the server
     */
    const snapshotsOf = (side) =>
        fs.readdirSync(backups(side)).filter((name) => name.startsWith('settings_default-user_'));

    // Files that the app does not write, put there by hand: the lists read what they can and skip the rest.
    beforeAll(() => {
        servers.pair.eachSide((side) => {
            const themes = path.join(side.userDirectory, 'themes');
            fs.mkdirSync(themes, { recursive: true });
            fs.writeFileSync(path.join(themes, 'Broken.json'), '{"name":');
            fs.writeFileSync(path.join(themes, 'Plain.txt'), 'No theme.');
            fs.mkdirSync(path.join(themes, 'A folder.json'));
            fs.writeFileSync(path.join(side.userDirectory, 'OpenAI Settings', 'Broken.json'), '[');
            fs.writeFileSync(path.join(side.userDirectory, 'worlds', 'Shouting.JSON'), '{}');
            fs.writeFileSync(path.join(backups(side), 'settings_someone-else_20200101-000000.json'), '{}');
        });
    });

    test('the settings, with the presets and the lists that come with them', async () => {
        const visitor = await servers.open();
        const got = await to(visitor, 'get')({}, 200);
        expect(JSON.parse(got.json.settings)).toBeTypeOf('object');
        expect(got.json.openai_setting_names).toEqual(['Golden Preset', 'Legacy 1.9']);
        expect(got.json.world_names).toEqual(['Lumen Atlas', 'Old Atlas', 'Shouting']);
        expect(got.headers['content-type']).toEqual(['application/json; charset=utf-8']);
        await visitor.same({ method: 'POST', path: '/api/settings/get' }, 200);
    });

    test('settings are saved, whatever the body holds', async () => {
        const visitor = await servers.open();
        const save = to(visitor, 'save');
        expect((await save({ a: [1, { b: null }], text: 'Zoë ☂' }, 200)).json).toEqual({ result: 'ok' });
        await to(visitor, 'get')({}, 200);
        await save([1, 2], 200);
        await visitor.same({ method: 'POST', path: '/api/settings/save' }, 200);
    });

    test('settings that cannot be read', async () => {
        const visitor = await servers.open();
        /** @type {(side: { userDirectory: string }) => string} */
        const file = (side) => path.join(side.userDirectory, 'settings.json');
        servers.pair.eachSide((side) => fs.renameSync(file(side), `${file(side)}.kept`));
        try {
            const refused = await to(visitor, 'get')({}, 500);
            expect(refused.text).toBe('Internal Server Error');
        } finally {
            servers.pair.eachSide((side) => fs.renameSync(`${file(side)}.kept`, file(side)));
        }
    });

    test('a snapshot is made, listed, read and restored', async () => {
        const visitor = await servers.open();
        await to(visitor, 'save')({ snapshot: 'first' }, 200);
        // Startup and the first save also make snapshots. Their names can coincide on just one server.
        await servers.pair.sameData();
        servers.pair.eachSide((side) => {
            for (const name of snapshotsOf(side)) fs.unlinkSync(path.join(backups(side), name));
        });
        const made = await to(visitor, 'make-snapshot')({}, 204);
        expect(made.text).toBe('');
        expect(made.headers['content-type']).toBeUndefined();
        await servers.pair.sameData();
        await to(visitor, 'save')({ snapshot: 'second' }, 200);

        const listed = await to(visitor, 'get-snapshots')({}, 200);
        expect(listed.json).toHaveLength(1);
        expect(listed.json[0].name).toMatch(/^settings_default-user_/);
        /**
         * @param {string} route
         * @param {number} status
         */
        const withName = (route, status) =>
            visitor.same((side) => ({ path: `/api/settings/${route}`, json: { name: snapshotsOf(side)[0] } }), status);

        const read = await withName('load-snapshot', 200);
        expect(read.json).toEqual({ snapshot: 'first' });
        expect(read.headers['content-type']).toEqual(['text/html; charset=utf-8']);
        await withName('restore-snapshot', 204);
        const settings = await to(visitor, 'get')({}, 200);
        expect(JSON.parse(settings.json.settings)).toEqual({ snapshot: 'first' });

        const old = 'settings_default-user_20200101-000000.json';
        servers.pair.eachSide((side) => fs.writeFileSync(path.join(backups(side), old), '{"old":true}'));
        expect((await to(visitor, 'load-snapshot')({ name: old }, 200)).json).toEqual({ old: true });
    });

    test('a snapshot that is asked for wrongly', async () => {
        const visitor = await servers.open();
        for (const route of ['load-snapshot', 'restore-snapshot']) {
            const send = to(visitor, route);
            expect((await send({ name: 'settings_someone-else_20200101-000000.json' }, 400)).json).toEqual({
                error: 'Invalid snapshot name',
            });
            await send({ name: 'settings_default-user_19990101-000000.json' }, 404);
            await send({ name: 'settings_default-user_../settings.json' }, 400);
            // A name that is no text.
            await send({ name: 7 }, 500);
            await send({ name: '' }, 400);
            await send({}, 400);
            await visitor.same({ method: 'POST', path: `/api/settings/${route}` }, 400);
        }
    });
});
