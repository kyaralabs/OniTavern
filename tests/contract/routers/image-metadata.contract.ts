import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';

import type { readMetadataIndex } from '../../../src/endpoints/image-metadata.ts';
import { GOLDEN } from '../util/fixtures.ts';
import { usePair } from '../util/pair.ts';

type MetadataIndex = Awaited<ReturnType<typeof readMetadataIndex>>;

describe('image metadata and background folders', () => {
    const servers = usePair({ userTemplate: GOLDEN });
    const base = '/api/image-metadata';
    const folders = base + '/folders';
    const ivy = 'User Avatars/persona-ivy.png';
    const index = 'image-metadata.json';

    test('a single picture and a batch with missing and unreadable files', async () => {
        const visitor = await servers.open();
        const single = await visitor.same({ path: base, json: { path: ivy, type: 'persona' } }, 200);
        expect(single.json).toMatchObject({
            hash: expect.stringMatching(/^[a-f0-9]{64}$/),
            thumbnailResolution: 96 * 144,
        });

        const paths = [ivy, 'missing.png', 'settings.json', '../outside.png', ivy];
        const batch = await visitor.same<MetadataIndex['images']>(
            { path: base + '/', json: { paths, type: 'persona' } },
            200,
        );
        expect(batch.json[ivy]).toEqual(single.json);
        await visitor.same({ path: base, json: { path: 'missing.png' } }, 404);
        await visitor.same({ path: base, json: { path: 'settings.json' } }, 404);
        await visitor.same({ path: base, json: { path: '../outside.png' } }, 500);
        await visitor.same({ schemaIssue: 'body.paths (expected array)', path: base, json: { paths: ivy } }, 400);
    });

    test('the gallery assigns backgrounds, changes the cover and removes the folder', async () => {
        const visitor = await servers.open();
        const sea = 'backgrounds/sea.png';
        const hill = 'backgrounds/hill.png';
        servers.pair.eachSide(({ userDirectory }) => {
            for (const file of [sea, hill]) {
                fs.copyFileSync(path.join(userDirectory, ivy), path.join(userDirectory, file));
            }
        });
        const made = await visitor.send({ path: folders + '/create', json: { name: '  Trips ☂  ' } });
        expect(visitor.compare<{ name: string }>(made, 200).json.name).toBe('Trips ☂');
        const ids = {
            reference: JSON.parse(String(made.reference.exchange.body)).id,
            candidate: JSON.parse(String(made.candidate.exchange.body)).id,
        };
        const change = (route: string, fields: object = {}, status = 200) =>
            visitor.same(({ name }) => ({ path: folders + route, json: { id: ids[name], ...fields } }), status);

        // A bad path after a valid one must leave both unassigned.
        await change('/assign', { paths: [sea, 'characters/Mira.png'] }, 500);
        const empty = await visitor.same<MetadataIndex>({ path: base + '/all', json: { prefix: 'backgrounds/' } }, 200);
        expect(empty.json.images).toEqual({});
        await change('/assign', { paths: [sea, sea, hill, 'backgrounds/missing.png'] });
        await visitor.same(
            ({ name }) => ({
                path: folders + '/set-thumbnails',
                json: {
                    updates: [
                        { id: 'missing', thumbnailFile: 'x.png' },
                        { id: ids[name], thumbnailFile: 'sea.png' },
                    ],
                },
            }),
            200,
        );
        await change('/update', { name: 'Summer' });
        await change('/update', { thumbnailFile: 'hill.png' });
        await visitor.same({ path: '/api/backgrounds/folders', json: {} }, 200);

        // Reading the picture fills in its metadata. Its folder must still be the one the gallery just made.
        await visitor.same({ path: base, json: { paths: [hill, 'characters/Mira.png'], type: 'bg' } }, 200);
        await change('/unassign', { paths: [sea] });
        const filtered = await visitor.same<MetadataIndex>(
            { path: base + '/all', json: { prefix: 'backgrounds/' } },
            200,
        );
        // The usual comparison replaces every UUID with the same placeholder.
        const { images } = JSON.parse(filtered.raw.body.toString());
        expect(images[sea].folderIds).toEqual([]);
        expect(images[hill].folderIds).toEqual([ids.candidate]);

        await change('/delete');
        const all = await visitor.same<MetadataIndex>({ path: base + '/all', json: {} }, 200);
        expect(all.json.folders).toEqual([]);
        expect(all.json.images[hill].folderIds).toEqual([]);
    });

    test('a missing folder is an error for assignment but not for removal from it', async () => {
        const visitor = await servers.open();
        const id = 'missing';
        const paths = ['backgrounds/first.png'];
        await visitor.same(
            {
                schemaIssue: 'body.name (expected string)',
                path: folders + '/create',
                json: { name: 7 },
            },
            400,
        );
        await visitor.same(
            {
                schemaIssue: 'body.updates.0.thumbnailFile (expected string)',
                path: folders + '/set-thumbnails',
                json: { updates: [{ id }] },
            },
            400,
        );
        for (const route of ['/update', '/delete', '/assign']) {
            await visitor.same(
                {
                    path: folders + route,
                    json: { id, paths },
                },
                404,
            );
        }
        await visitor.same({ path: folders + '/unassign', json: { id, paths } }, 200);
        for (const route of ['/assign', '/unassign']) {
            await visitor.same(
                {
                    path: folders + route,
                    schemaIssue: 'body.paths (expected array)',
                    json: { id, paths: 'first.png' },
                },
                400,
            );
        }
    });

    test('an unreadable index', async () => {
        const visitor = await servers.open();
        servers.pair.eachSide(({ userDirectory }) => {
            const file = path.join(userDirectory, index);
            fs.rmSync(file, { force: true });
            fs.mkdirSync(file);
        });
        try {
            await visitor.same<MetadataIndex>({ path: base + '/all', json: {} }, 500);
        } finally {
            servers.pair.eachSide(({ userDirectory }) => fs.rmdirSync(path.join(userDirectory, index)));
        }
    });
});
