import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';

import { GOLDEN } from '../util/fixtures.js';
import { usePair } from '../util/pair.js';

describe('the pictures and other media of the user', () => {
    const servers = usePair({ userTemplate: GOLDEN });
    /** @type {(visitor: Awaited<ReturnType<typeof servers.open>>, route: string) => (json: any, status: number, issue?: string) => Promise<any>} */
    const to = (visitor, route) => (json, status, issue) =>
        visitor.same(
            {
                schemaIssue: issue,
                path: `/api/images/${route}`,
                json,
            },
            status,
        );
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

        expect((await upload({ format: 'png' }, 400, 'body.image (expected string)')).json).toEqual({
            error: 'No image data provided',
        });
        expect((await upload({ image }, 400, 'body.format (expected string)')).json).toEqual({
            error: 'Invalid image format',
        });
        await upload({ image, format: 'exe' }, 400);
        await upload({ image, format: 'PNG' }, 400);
        await upload({}, 400, 'body.image (expected string), body.format (expected string)');
        await visitor.same(
            {
                schemaIssue: 'body.image (expected string), body.format (expected string)',
                method: 'POST',
                path: '/api/images/upload',
            },
            400,
        );
        expect((await upload({ image: 7, format: 'png' }, 500, 'body.image (expected string)')).json).toEqual({
            error: 'Failed to save the image',
        });
        await upload({ image, format: 'png', filename: 7 }, 500, 'body.filename (expected string)');
        await upload({ image, format: 'png', ch_name: 7 }, 500, 'body.ch_name (expected string)');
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
        expect((await list({ folder: 7 }, 500, 'body.folder (expected string)')).json).toEqual({
            error: 'Unable to retrieve files',
        });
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
        await visitor.same(
            {
                path: '/api/images/list/%E0%A4%A',
                json: {},
                schemaIssue: 'params (invalid encoding)',
            },
            400,
        );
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
        expect((await remove({}, 400, 'body.path (expected string)')).text).toBe('No path specified');
        await remove({ path: 7 }, 500, 'body.path (expected string)');
        // A folder, and the folder of all of them.
        await remove({ path: '/user/images/Mira' }, 500);
        await remove({ path: '/user/images' }, 500);
    });
});
