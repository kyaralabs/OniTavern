import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';

import { REPO_ROOT } from '../../util/test-server.js';
import { describePicture } from '../util/describe.js';
import { formWithFile, GOLDEN } from '../util/fixtures.js';
import { usePair } from '../util/pair.js';

describe('the pictures of personas', () => {
    const servers = usePair({ userTemplate: GOLDEN });
    const ivy = fs.readFileSync(path.join(GOLDEN, 'User Avatars', 'persona-ivy.png'));
    const wren = fs.readFileSync(path.join(GOLDEN, 'User Avatars', 'persona-wren.png'));
    const animated = fs.readFileSync(path.join(REPO_ROOT, 'tests', 'fixtures', 'pictures', 'animated.avif'));
    const upload = '/api/avatars/upload';
    const remove = '/api/avatars/delete';
    /** @type {(name: string) => import('../util/pair.js').RequestSpec} */
    const picture = (name) => ({ path: `/User%20Avatars/${name}`, describeBody: describePicture });
    /** @type {(name: string) => import('../util/pair.js').RequestSpec} */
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
        await visitor.same({ schemaIssue: 'file (required)', path: upload, form: noFile }, 400);
        // Both reject the name before reading the picture. Only the reference keeps the upload.
        const { reference, candidate } = servers.pair;
        const uploads = path.join(reference.dataRoot, '_uploads');
        const candidateUploads = path.join(candidate.dataRoot, '_uploads');
        const before = fs.readdirSync(uploads);
        const beforeCandidate = fs.readdirSync(candidateUploads);
        await visitor.same({ path: upload, form: formWithFile('a.png', ivy, { overwrite_name: '../x.png' }) }, 400);
        expect(fs.readdirSync(candidateUploads)).toEqual(beforeCandidate);
        const left = fs.readdirSync(uploads).filter((file) => !before.includes(file));
        expect(left).toHaveLength(1);
        const temporary = path.join(uploads, left[0]);
        expect(fs.readFileSync(temporary)).toEqual(ivy);
        fs.unlinkSync(temporary);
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
        await visitor.same(
            {
                schemaIssue: 'body.avatar (expected string)',
                path: remove,
                json: { avatar: ['a/b'] },
            },
            400,
        );
        await visitor.same({ schemaIssue: 'body.avatar (expected string)', path: remove, json: { avatar: 7 } }, 500);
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
        const added = await visitor.same(
            {
                path: '/api/avatars/upload?x',
                form: formWithFile('a.png', ivy),
            },
            200,
        );
        expect(added.headers['clear-site-data']).toBeUndefined();
    });
});
