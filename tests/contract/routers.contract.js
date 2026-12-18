/**
 * What the routes of each file do with requests that mean something: what they answer, and what they leave in the
 * data folder. `routes.contract.js` sends every route the same few requests; the cases here are written for one
 * file of routes, before the file moves from Express to Hono.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';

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
            // The headers of the list, with its length, and no body.
            const headers = await visitor.same({ method: 'HEAD', path: discover }, 200);
            expect(headers.headers['content-length']).toEqual(list.headers['content-length']);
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
