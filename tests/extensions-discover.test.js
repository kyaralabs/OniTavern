import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';

// extensions.js reads this config value per request; the env var override avoids needing a config.yaml in the test environment
process.env.SILLYTAVERN_EXTENSIONS_ENABLED = 'true';

// The extensions endpoint resolves the built-in extensions folder relative to the repo root
const originalCwd = process.cwd();
beforeAll(() => process.chdir(path.resolve(originalCwd, '..')));
afterAll(() => process.chdir(originalCwd));

describe('extensions discover', () => {
    /** @type {import('node:http').Server} */
    let server;
    let baseUrl;

    beforeAll(async () => {
        const { default: express } = await import('express');
        const { router } = await import('../src/endpoints/extensions.js');
        const app = express();
        app.use(router);
        server = app.listen(0, '127.0.0.1');
        await new Promise((resolve) => server.once('listening', resolve));
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    afterAll(async () => {
        await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    });

    test('lists every built-in extension folder with a manifest', async () => {
        const response = await fetch(`${baseUrl}/discover`);
        expect(response.status).toBe(200);
        const extensions = await response.json();

        const builtIn = fs
            .readdirSync('public/scripts/extensions', { withFileTypes: true })
            .filter(
                (f) =>
                    f.isDirectory() && fs.existsSync(path.join('public/scripts/extensions', f.name, 'manifest.json')),
            )
            .map((f) => f.name);

        expect(builtIn.length).toBeGreaterThan(0);
        expect(extensions).toEqual(builtIn.map((name) => ({ type: 'system', name })));
    });

    test('no longer serves the extension installer', async () => {
        const response = await fetch(`${baseUrl}/install`, { method: 'POST' });
        expect(response.status).toBe(404);
    });
});
