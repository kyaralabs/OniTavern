/**
 * Starts the real server on a copy of the golden user data folder and restores settings snapshots: the one named is
 * restored without changing its formatting. A damaged snapshot leaves the live settings as they were.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { ApiClient, createDataRoot, REPO_ROOT, startServer } from '../util/test-server.js';

const TEMPLATE = path.join(REPO_ROOT, 'tests', 'fixtures', 'golden-data', 'default-user');

describe('restoring a settings snapshot', () => {
    /** @type {string} */
    let dataRoot;
    /** @type {string} */
    let liveSettings;
    /** @type {string} */
    let backups;
    /** @type {Buffer} */
    let original;
    /** @type {Awaited<ReturnType<typeof startServer>>} */
    let server;
    /** @type {ApiClient} */
    let api;

    /** @param {string} name */
    const restore = (name) => api.post('/api/settings/restore-snapshot', { name });

    beforeAll(async () => {
        dataRoot = createDataRoot({ userTemplate: TEMPLATE });
        liveSettings = path.join(dataRoot, 'default-user', 'settings.json');
        backups = path.join(dataRoot, 'default-user', 'backups');
        original = fs.readFileSync(liveSettings);
        server = await startServer({ dataRoot });
        api = await new ApiClient(server.url).init();
    }, 60_000);

    beforeEach(() => fs.writeFileSync(liveSettings, original));

    afterAll(async () => {
        await server?.stop();
        if (dataRoot) {
            fs.rmSync(dataRoot, { recursive: true, force: true });
        }
    });

    test('the snapshot named is restored as it was saved, not the latest one', async () => {
        const older = Buffer.from('  {"username": "Older Zoë"}\r\n');
        const olderFile = path.join(backups, 'settings_default-user_20251231-235900.json');
        const newerFile = path.join(backups, 'settings_default-user_20260101-000000.json');
        fs.writeFileSync(olderFile, '\uFEFF' + older.toString());
        fs.writeFileSync(newerFile, '{"username": "Newer"}');

        const response = await restore('settings_default-user_20251231-235900.json');

        expect(response.status).toBe(204);
        expect(fs.readFileSync(liveSettings).equals(older)).toBe(true);
    });

    test.each([
        [
            'contains an array',
            'settings_default-user_20251231-235850.json',
            (/** @type {string} */ file) => fs.writeFileSync(file, '[]'),
        ],
        [
            'is not valid JSON',
            'settings_default-user_20251231-235800.json',
            (/** @type {string} */ file) => fs.writeFileSync(file, '{"username":'),
        ],
        [
            'is a folder',
            'settings_default-user_20251231-235700.json',
            (/** @type {string} */ file) => fs.mkdirSync(file),
        ],
    ])('a snapshot that %s is refused, and the live settings are kept', async (_, name, make) => {
        make(path.join(backups, name));

        const response = await restore(name);

        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: expect.any(String) });
        expect(fs.readFileSync(liveSettings).equals(original)).toBe(true);
    });
});
