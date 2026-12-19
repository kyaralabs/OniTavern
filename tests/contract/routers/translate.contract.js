import { describe, expect, test } from 'vitest';
import { usePair } from '../util/pair.js';

describe('removed translation services', () => {
    const servers = usePair();

    test.for(['bing', 'deepl', 'deeplx', 'google', 'libre', 'lingva', 'onering', 'yandex'])(
        'POST /api/translate/%s now answers like a missing route',
        async (provider) => {
            const visitor = await servers.open();
            const { reference, candidate } = await visitor.send({ path: `/api/translate/${provider}`, json: {} });
            expect(reference.description.status).toBe(400);
            expect(candidate.description.status).toBe(404);
            const missing = await visitor.send({ path: '/api/translate/no-such-route', json: {} });
            expect(candidate.description).toEqual(missing.candidate.description);
        },
    );

    test.for(['libre_url', 'lingva_url', 'oneringtranslator_url', 'deeplx_url'])(
        '%s no longer bypasses the default secret exposure setting',
        async (key) => {
            const visitor = await servers.open();
            const value = 'https://test.invalid';
            await visitor.same({ path: '/api/secrets/write', json: { key, value } }, 200);
            const { reference, candidate } = await visitor.send({ path: '/api/secrets/find', json: { key } });
            expect(reference.description.body?.json).toEqual({ value });
            expect(candidate.description.status).toBe(403);
        },
    );
});
