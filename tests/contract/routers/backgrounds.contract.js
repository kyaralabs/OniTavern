import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';

import { REPO_ROOT } from '../../util/test-server.js';
import { describePicture } from '../util/describe.js';
import { formWithFile, GOLDEN } from '../util/fixtures.js';
import { usePair } from '../util/pair.js';

describe('the backgrounds', () => {
    const servers = usePair({ userTemplate: GOLDEN });
    /** @type {(visitor: Awaited<ReturnType<typeof servers.open>>, route: string) => (json: any, status: number, issue?: string) => Promise<any>} */
    const to = (visitor, route) => (json, status, issue) =>
        visitor.same(
            {
                schemaIssue: issue,
                path: `/api/backgrounds/${route}`,
                json,
            },
            status,
        );
    const ivy = fs.readFileSync(path.join(GOLDEN, 'User Avatars', 'persona-ivy.png'));
    const wren = fs.readFileSync(path.join(GOLDEN, 'User Avatars', 'persona-wren.png'));
    const animated = fs.readFileSync(path.join(REPO_ROOT, 'tests', 'fixtures', 'pictures', 'animated.avif'));
    const upload = '/api/backgrounds/upload';
    /** @type {(name: string) => import('../util/pair.js').RequestSpec} */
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
        expect(
            (
                await visitor.same(
                    {
                        schemaIssue: 'file (required)',
                        path: upload,
                        form: new FormData(),
                    },
                    400,
                )
            ).text,
        ).toBe('Bad Request');
        await visitor.same({ schemaIssue: 'file (required)', path: upload, json: { avatar: 'a.png' } }, 400);
        await visitor.same({ schemaIssue: 'file (required)', method: 'POST', path: upload }, 400);
    });

    /** @param {Awaited<ReturnType<typeof servers.open>>} visitor @param {string} name @param {string} file */
    async function putInFolder(visitor, name, file) {
        const made = await visitor.send({ path: '/api/image-metadata/folders/create', json: { name } });
        visitor.compare(made, 200);
        /** @type {(body: Buffer | undefined) => string} */
        const idIn = (body) => JSON.parse(String(body)).id;
        const ids = { reference: idIn(made.reference.exchange.body), candidate: idIn(made.candidate.exchange.body) };
        await visitor.same(
            (side) => ({
                path: '/api/image-metadata/folders/assign',
                json: { paths: [`backgrounds/${file}`], id: ids[side.name] },
            }),
            200,
        );
        return ids;
    }

    test('the folders of the backgrounds', async () => {
        const visitor = await servers.open();
        const none = await to(visitor, 'folders')({}, 200);
        expect(none.json).toEqual({ folders: [], imageFolderMap: {} });

        await visitor.same({ path: upload, form: formWithFile('in a folder.png', ivy) }, 200);
        const ids = await putInFolder(visitor, 'Night ☂', 'in a folder.png');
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
        const ids = await putInFolder(visitor, 'Covers', 'Other.png');
        await visitor.same(
            ({ name }) => ({
                path: '/api/image-metadata/folders/update',
                json: { id: ids[name], thumbnailFile: 'Other.png' },
            }),
            200,
        );
        await rename({ old_bg: 'Other.png', new_bg: '../up/a:b.png' }, 200);
        // Both servers clean the filename. Only the reference uses the raw name for the index and cover.
        const actual = 'backgrounds/..upab.png';
        const raw = 'up/a:b.png';
        for (const { name, userDirectory } of [servers.pair.candidate, servers.pair.reference]) {
            expect(fs.readFileSync(path.join(userDirectory, actual)).equals(wren)).toBe(true);
            const file = path.join(userDirectory, 'image-metadata.json');
            /** @type {Awaited<ReturnType<typeof import('../../../src/endpoints/image-metadata.ts').readMetadataIndex>>} */
            const index = JSON.parse(fs.readFileSync(file, 'utf8'));
            const folder = index.folders.find((item) => item.id === ids[name]);
            if (!folder) throw new Error('Missing cover folder');
            const reference = name === 'reference';
            expect(index.images[reference ? raw : actual]?.folderIds).toEqual([ids[name]]);
            expect(index.images[reference ? actual : raw]).toBeUndefined();
            expect(index.images['backgrounds/Other.png']).toBeUndefined();
            expect(folder.thumbnailFile).toBe(reference ? 'a:b.png' : '..upab.png');
            if (reference) {
                index.images[actual] = index.images[raw];
                delete index.images[raw];
                folder.thumbnailFile = '..upab.png';
                fs.writeFileSync(file, JSON.stringify(index, null, 4));
            }
        }
        await servers.pair.sameData();
        await rename({ old_bg: 'x.png' }, 500, 'body.new_bg (expected string)');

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
        await remove({}, 500, 'body.bg (expected string)');
        await remove({ bg: 7 }, 500, 'body.bg (expected string)');
        const all = await to(visitor, 'all')({}, 200);
        expect(all.json.images.map((/** @type {{ filename: string }} */ image) => image.filename)).toContain(
            '..upab.png',
        );
    });
});
