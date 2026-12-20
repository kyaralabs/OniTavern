import fs from 'node:fs';
import path from 'node:path';
import { zipSync } from 'fflate';
import { describe, expect, test } from 'vitest';

import { formWithFile, GOLDEN } from '../util/fixtures.js';
import { usePair } from '../util/pair.js';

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
        await get(visitor, 'Gone');
        await visitor.same({ path: '/api/sprites/get?name=Mira&name=' }, 200);

        expect(
            (await visitor.same({ schemaIssue: 'query.name (invalid type)', path: '/api/sprites/get' }, 200)).json,
        ).toEqual([]);
        await visitor.same({ schemaIssue: 'query.name (invalid type)', path: '/api/sprites/get?name[x]=Mira' }, 200);
        await visitor.same({ method: 'HEAD', path: '/api/sprites/get?name=Mira' }, 200);
    });

    /**
     * Only the reference keeps rejected sprites and archives until the server restarts.
     * @param {Awaited<ReturnType<typeof servers.open>>} visitor
     * @param {import('../util/pair.js').RequestSpec} request
     * @param {number} status
     * @param {Buffer} original
     */
    async function rejectedUpload(visitor, request, status, original) {
        const { reference, candidate } = servers.pair;
        const uploads = path.join(reference.dataRoot, '_uploads');
        const before = fs.readdirSync(uploads);
        const answer = await visitor.same(request, status);
        expect(fs.readdirSync(path.join(candidate.dataRoot, '_uploads'))).toEqual([]);

        const left = fs.readdirSync(uploads).filter((file) => !before.includes(file));
        expect(left).toHaveLength(1);
        const temporary = path.join(uploads, left[0]);
        expect(fs.readFileSync(temporary).equals(original)).toBe(true);
        fs.unlinkSync(temporary);
        return answer;
    }

    test('a sprite is added and deleted', async () => {
        const visitor = await servers.open();
        const upload = '/api/sprites/upload';
        /** @type {(fields: Record<string, string>, file?: string) => import('../util/pair.js').RequestSpec} */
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

        const missing = { ...sprite({ name: 'Zoë ☂' }), schemaIssue: 'body.label (expected string)' };
        expect((await rejectedUpload(visitor, missing, 400, ivy)).text).toBe('Bad Request');
        await servers.pair.sameData();
        await rejectedUpload(visitor, sprite({ label: '', name: 'Mira' }), 400, ivy);
        await rejectedUpload(visitor, sprite({ label: 'joy', name: '..' }), 400, ivy);
        await rejectedUpload(visitor, sprite({ label: 'joy', name: 'a/..' }), 400, ivy);
        await rejectedUpload(visitor, sprite({ label: 'joy', name: 'Mira.png' }), 404, ivy);
        // With no name the folder is named after the text that stands for nothing.
        await visitor.same({ ...sprite({ label: 'joy' }), schemaIssue: 'body.name (expected string)' }, 200);
        servers.pair.expectReferenceFile('characters/undefined/joy.png', ivy);
        const noFile = new FormData();
        noFile.set('name', 'Mira');
        noFile.set('label', 'joy');
        await visitor.same({ schemaIssue: 'file (required)', path: upload, form: noFile }, 400);
        await visitor.same(
            {
                schemaIssue: 'file (required)',
                path: upload,
                json: { name: 'Mira', label: 'joy' },
            },
            400,
        );

        /** @type {(json: any, status: number, issue?: string) => Promise<any>} */
        const remove = (json, status, issue) =>
            visitor.same({ schemaIssue: issue, path: '/api/sprites/delete', json }, status);
        expect((await remove({ name: 'Zoë ☂', label: 'joy' }, 200)).text).toBe('OK');
        await remove({ name: 'Zoë ☂', label: 'joy' }, 200);
        await remove({ name: 'Zoë ☂', label: 'no such', spriteName: 'joy-2' }, 200);
        await remove({ name: 'Zoë ☂/alt', spriteName: '..upa' }, 200);
        await servers.pair.sameData();
        await remove({ name: 'Gone', label: 'joy' }, 404);
        await remove({ name: 'Mira.png', label: 'joy' }, 404);
        await remove({ name: '..', label: 'joy' }, 404);
        await remove({ name: 'Mira' }, 400, 'body.label (invalid value)');
        await remove({ name: '', label: 'joy' }, 400);
        // With no name, the folder that an upload with no name made.
        await remove({ label: 'joy' }, 200, 'body.name (expected string)');
        await remove({ name: 'Mira', label: 7 }, 200, 'body.label (expected string)');
        await visitor.same(
            {
                schemaIssue: 'body.name (expected string)',
                method: 'POST',
                path: '/api/sprites/delete',
            },
            400,
        );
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

        /** @param {string} name @param {Buffer<ArrayBuffer>} bytes @param {number} status @param {string} [file] */
        const rejectArchive = (name, bytes, status, file = 'pack.zip') =>
            rejectedUpload(visitor, { path: upload, form: formWithFile(file, bytes, { name }) }, status, bytes);
        // What is no archive, and an archive with a file that leaves its folder.
        await rejectArchive('Mira', Buffer.from('no archive'), 500, 'no archive.zip');
        const leaving = Buffer.from(zipSync({ 'first.png': joy, 'folder/../up.png': joy }));
        await rejectArchive('Leaving', leaving, 500, 'a.zip');
        await rejectArchive('', archive, 400);
        await rejectArchive('..', archive, 400);
        await rejectArchive('Mira.png', archive, 404);
        await visitor.same(
            {
                schemaIssue: 'body.name (expected string)',
                path: upload,
                form: formWithFile('pack.zip', archive),
            },
            200,
        );
        servers.pair.expectReferenceFile('characters/undefined/joy.webp', ivy);
        servers.pair.expectReferenceFile('characters/undefined/sad ☂.webp', joy);
        await visitor.same({ schemaIssue: 'file (required)', path: upload, json: { name: 'Mira' } }, 400);
    });
});
