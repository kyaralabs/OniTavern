import { describe, expect, test } from 'vitest';
import { usePair } from '../util/pair.ts';

describe('removed Data Maid', () => {
    const servers = usePair();

    test.for(['report', 'view', 'delete', 'finalize'])('%s answers like a missing route', async (route) => {
        const visitor = await servers.open();
        const request = route === 'view' ? {} : { json: {} };
        const { reference, candidate } = await visitor.send({ path: `/api/data-maid/${route}`, ...request });
        expect(reference.description.status).toBe(route === 'report' ? 200 : 400);
        expect(candidate.description.status).toBe(404);
        const missing = await visitor.send({ path: '/api/data-maid/no-such-route', ...request });
        expect(candidate.description).toEqual(missing.candidate.description);
    });
});
