import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, test } from 'vitest';

import { GOLDEN, keepStartupSnapshot } from '../util/fixtures.js';
import { usePair } from '../util/pair.js';

describe('the settings', () => {
    const servers = usePair({ userTemplate: GOLDEN });
    /** @type {(visitor: ReturnType<typeof servers.visitor>, route: string) => (json: any, status: number, issue?: string) => Promise<import('../util/pair.js').Answer>} */
    const to = (visitor, route) => (json, status, issue) =>
        visitor.same({ path: `/api/settings/${route}`, json, schemaIssue: issue }, status);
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
        servers.pair.eachSide(keepStartupSnapshot);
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
        expect(got.json).not.toHaveProperty('movingUIPresets');
        expect(got.json.openai_setting_names).toEqual(['Golden Preset', 'Legacy 1.9']);
        expect(got.json.world_names).toEqual(['Harbour Rules', 'Lumen Atlas', 'Old Atlas', 'Shouting']);
        expect(got.headers['content-type']).toEqual(['application/json; charset=utf-8']);
        await visitor.same({ method: 'POST', path: '/api/settings/get' }, 200);
    });

    test('settings accept arbitrary object fields and refuse arrays', async () => {
        const visitor = await servers.open();
        const save = to(visitor, 'save');
        expect((await save({ a: [1, { b: null }], text: 'Zoë ☂' }, 200)).json).toEqual({ result: 'ok' });
        await to(visitor, 'get')({}, 200);
        await save([1, 2], 200, 'body (expected object)');
        servers.pair.eachSide(({ name, userDirectory }) => {
            const saved = JSON.parse(fs.readFileSync(path.join(userDirectory, 'settings.json'), 'utf8'));
            expect(saved).toEqual(name === 'reference' ? [1, 2] : { a: [1, { b: null }], text: 'Zoë ☂' });
        });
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
        // Check the automatic snapshots before clearing them to exercise the manual one.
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
            await send({ name: 7 }, 500, 'body.name (expected string)');
            await send({ name: '' }, 400);
            await send({}, 400, 'body.name (expected string)');
            await visitor.same(
                {
                    method: 'POST',
                    schemaIssue: 'body.name (expected string)',
                    path: `/api/settings/${route}`,
                },
                400,
            );
        }
    });
});
