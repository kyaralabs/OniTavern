import fs from 'node:fs';
import path from 'node:path';

import storage from 'node-persist';
import { expect, test } from 'vitest';

import { createDataRoot, startServer } from '../util/test-server.js';

test('startup removes stale character cache entries and keeps current cards', async () => {
    const dataRoot = createDataRoot();
    const dir = path.join(dataRoot, '_cache', 'characters');
    const cache = storage.create({ dir, expiredInterval: 0, writeQueue: false });
    let server;
    try {
        await cache.init();
        const card = path.join(dataRoot, 'default-user', 'characters', 'Mira.png');
        fs.mkdirSync(path.dirname(card), { recursive: true });
        fs.copyFileSync('tests/fixtures/golden-data/default-user/characters/Mira.png', card);
        const current = `${card}-${fs.statSync(card).mtimeMs}`;
        const old = `${card}-1000`;
        const deleted = path.join(path.dirname(card), 'Deleted.png-2000');
        await cache.setItem(current, 'current');
        await cache.setItem(old, 'outdated');
        await cache.setItem(deleted, 'deleted');
        await cache.setItem('other-data', 'unrelated');
        const upper = path.join(path.dirname(card), 'Other.PNG');
        fs.copyFileSync(card, upper);
        const upperKey = `${upper}-${fs.statSync(upper).mtimeMs}`;
        await cache.setItem(upperKey, 'upper');
        // A digest-shaped filename alone is not proof that the file belongs to this cache.
        const unrelated = cache.getDatumPath('unrelated');
        const contents = JSON.stringify({ key: current, value: 'another file' });
        fs.writeFileSync(unrelated, contents);

        server = await startServer({ dataRoot, env: { SILLYTAVERN_PERFORMANCE_USEDISKCACHE: 'true' } });

        expect(await cache.getItem(current)).toBe('current');
        expect(await cache.getItem('other-data')).toBe('unrelated');
        expect(fs.readFileSync(unrelated, 'utf8')).toBe(contents);
        expect(await cache.getItem(upperKey)).toBe('upper');
        expect(fs.existsSync(cache.getDatumPath(old))).toBe(false);
        expect(fs.existsSync(cache.getDatumPath(deleted))).toBe(false);
    } finally {
        await server?.stop();
        fs.rmSync(dataRoot, { recursive: true, force: true });
    }
});
