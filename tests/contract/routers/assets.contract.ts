import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';

import { usePair } from '../util/pair.ts';

describe('the removed Asset Marketplace', () => {
    const servers = usePair();

    test.for(['get', 'character', 'download', 'delete'])(
        'POST /api/assets/%s answers like a missing route',
        async (route) => {
            const visitor = await servers.open();
            const { reference, candidate } = await visitor.send({ path: `/api/assets/${route}`, json: {} });
            expect(reference.description.status).toBe(route === 'get' ? 200 : 400);
            expect(candidate.description.status).toBe(404);
            const missing = await visitor.send({ path: '/api/assets/no-such-route', json: {} });
            expect(candidate.description).toEqual(missing.candidate.description);
        },
    );

    test('installed assets are still served at their original URLs', async () => {
        const bytes = Buffer.from([0x49, 0x44, 0x33, 0xff, 0, 0x80]);
        servers.pair.eachSide(({ userDirectory }) => {
            const folder = path.join(userDirectory, 'assets', 'bgm');
            fs.mkdirSync(folder, { recursive: true });
            fs.writeFileSync(path.join(folder, 'rain.mp3'), bytes);
        });
        const visitor = await servers.open();
        const read = await visitor.same({ path: '/assets/bgm/rain.mp3' }, 200);
        expect(read.raw.body).toEqual(bytes);
    });
});
