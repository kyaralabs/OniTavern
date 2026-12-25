import process from 'node:process';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { listen } from '../util/listen.ts';

// extensions.ts reads this config value per request; the env var override avoids needing a config.yaml in the test environment
process.env.SILLYTAVERN_EXTENSIONS_ENABLED = 'true';

describe('extensions discover', () => {
    let baseUrl: string;
    let close: () => Promise<void>;

    beforeAll(async () => {
        const { router } = await import('../../src/endpoints/extensions.ts');
        ({ url: baseUrl, close } = await listen(router));
    });

    afterAll(() => close());

    test('no longer serves the extension installer', async () => {
        const response = await fetch(`${baseUrl}/install`, { method: 'POST' });
        expect(response.status).toBe(404);
    });
});
