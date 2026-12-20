import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';

import { REPO_ROOT } from '../../util/test-server.js';
import { describePicture } from '../util/describe.js';
import { formWithFile, GOLDEN } from '../util/fixtures.js';
import { usePair } from '../util/pair.js';

describe('the thumbnails', () => {
    const servers = usePair({ userTemplate: GOLDEN });
    const ivy = fs.readFileSync(path.join(GOLDEN, 'User Avatars', 'persona-ivy.png'));
    const animated = fs.readFileSync(path.join(REPO_ROOT, 'tests', 'fixtures', 'pictures', 'animated.avif'));
    const firefox = 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0';
    const later = new Date(Date.now() + 86_400_000).toUTCString();
    /** @type {(query: string, more?: Partial<import('../util/pair.js').RequestSpec>) => import('../util/pair.js').RequestSpec} */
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
        for (const [query, issue] of [
            ['', 'query.file (expected string), query.type (invalid value)'],
            ['type=avatar', 'query.file (expected string)'],
            ['file=Mira.png', 'query.type (invalid value)'],
            ['type=other&file=Mira.png', 'query.type (invalid value)'],
            ['type=AVATAR&file=Mira.png', 'query.type (invalid value)'],
            ['type=avatar&file=Mira.png&file=Cora.png', 'query.file (expected string)'],
            ['type[]=avatar&file=Mira.png', 'query.type (invalid value)'],
            ['type=avatar&file[name]=Mira.png', 'query.file (expected string)'],
        ]) {
            expect((await visitor.same({ schemaIssue: issue, path: `/thumbnail?${query}` }, 400)).text).toBe(
                'Bad Request',
            );
        }
        for (const file of ['../settings.json', '..', 'a%2Fb.png', 'a:b.png', '']) {
            // With no name it is the folder that would be sent, which fails.
            await visitor.same({ path: `/thumbnail?type=avatar&file=${file}` }, file === '' ? 500 : 403);
        }
        await visitor.same({ path: '/thumbnail/Mira.png?type=avatar&file=Mira.png' }, 404);
        // Slashes after the address: Express takes one with the address, and one more is still the route.
        await visitor.same(made('type=avatar&file=Mira.png', { path: '/thumbnail//?type=avatar&file=Mira.png' }), 200);
        await visitor.same({ path: '/thumbnail///?type=avatar&file=Mira.png' }, 404);
        // The helper checks that the candidate drops the length on HEAD.
        const refused = await visitor.same(
            {
                schemaIssue: 'query.type (invalid value)',
                method: 'HEAD',
                path: '/thumbnail?type=other&file=Mira.png',
            },
            400,
        );
        expect(refused.headers['content-length']).toEqual(['11']);
        await visitor.same({ method: 'POST', path: '/thumbnail?type=avatar&file=Mira.png' }, 404);
    });
});
