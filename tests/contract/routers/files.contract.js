import { describe, expect, test } from 'vitest';

import { GOLDEN } from '../util/fixtures.js';
import { usePair } from '../util/pair.js';

describe('the files of the user', () => {
    const servers = usePair({ userTemplate: GOLDEN });
    /** @type {(visitor: Awaited<ReturnType<typeof servers.open>>, route: string) => (json: any, status: number, issue?: string) => Promise<any>} */
    const to = (visitor, route) => (json, status, issue) =>
        visitor.same({ schemaIssue: issue, path: `/api/files/${route}`, json }, status);
    const data = Buffer.from('A note. Zoë ☂').toString('base64');

    test('a name is made the name of a file', async () => {
        const visitor = await servers.open();
        const clean = to(visitor, 'sanitize-filename');
        expect((await clean({ fileName: '../a:b*c?.txt' }, 200)).json).toEqual({ fileName: '..abc.txt' });
        expect((await clean({ fileName: 7 }, 200)).json).toEqual({ fileName: '7' });
        // What is no text is made one.
        await clean({}, 200, 'body.fileName (invalid type)');
        await clean({ fileName: null }, 200, 'body.fileName (invalid type)');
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
        expect((await verify({ urls: 'a text' }, 400, 'body.urls (expected array)')).text).toBe('No URLs specified');
        await verify({ urls: [7] }, 500, 'body.urls.0 (expected string)');

        const remove = to(visitor, 'delete');
        await remove({ path: '/user/files/note_1-a.txt' }, 200);
        expect((await remove({ path: '/user/files/note_1-a.txt' }, 404)).text).toBe('File not found');
        expect((await remove({ path: '/settings.json' }, 400)).text).toBe('Invalid path');
        await remove({ path: '/user/files/../../settings.json' }, 400);
        expect((await remove({}, 400, 'body.path (expected string)')).text).toBe('No path specified');
        await remove({ path: 7 }, 500, 'body.path (expected string)');
        // The folder itself.
        await remove({ path: '/user/files' }, 500);
    });

    test('a file that may not be kept', async () => {
        const visitor = await servers.open();
        const upload = to(visitor, 'upload');
        expect((await upload({ data }, 400, 'body.name (expected string)')).text).toBe('No upload name specified');
        expect((await upload({ name: 'a.txt' }, 400, 'body.data (expected string)')).text).toBe(
            'No upload data specified',
        );
        expect((await upload({ name: 'a b.txt', data }, 400)).text).toContain('Illegal character');
        expect((await upload({ name: 'a.EXE', data }, 400)).text).toBe('Forbidden file extension.');
        await upload({ name: '.hidden', data }, 400);
        await upload({ name: 'con', data }, 400);
        await upload({ name: '../a.txt', data }, 400);
        await upload({ name: 7, data }, 500, 'body.name (expected string)');
        // The reference wrote an empty file for numeric data.
        await upload({ name: 'odd.txt', data: 'not base64 ☂' }, 200);
        await upload({ name: 'number.txt', data: 7 }, 200, 'body.data (expected string)');
        servers.pair.expectReferenceFile('user/files/number.txt', '');
    });
});
