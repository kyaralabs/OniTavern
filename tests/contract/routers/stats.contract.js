import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { undoStatsRecount } from '../accepted-differences.js';
import { usePair } from '../util/pair.js';

describe('removed lifetime statistics', () => {
    const servers = usePair();

    test.for(['get', 'update', 'recreate'])('%s answers like a missing route and creates no file', async (route) => {
        const visitor = await servers.open();
        const { reference, candidate } = await visitor.send({ path: `/api/stats/${route}`, json: {} });
        expect(reference.description.status).toBe(200);
        expect(candidate.description.status).toBe(404);
        const missing = await visitor.send({ path: '/api/stats/no-such-route', json: {} });
        expect(candidate.description).toEqual(missing.candidate.description);
        expect(fs.existsSync(path.join(servers.pair.candidate.userDirectory, 'stats.json'))).toBe(false);
        if (route === 'recreate') undoStatsRecount(servers.pair.reference.userDirectory);
    });
});
