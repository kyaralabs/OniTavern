import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { webAssets } from '../../src/app-assets.ts';
import { createRouter } from '../../src/routing.ts';
import { listen } from '../util/listen.ts';
import { createDataRoot } from '../util/test-server.ts';

test.for(['missing', 'retained /next'])('show build instructions for a %s build', async (build, { onTestFinished }) => {
    const root = createDataRoot();
    onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }));
    if (build === 'retained /next') {
        fs.writeFileSync(path.join(root, 'index.html'), 'old entry point');
        fs.writeFileSync(path.join(root, 'manifest.webmanifest'), '{"start_url":"/next"}');
    }
    const router = createRouter();
    router.get('/', webAssets(root).index);
    const server = await listen(router);
    onTestFinished(server.close);

    const response = await fetch(server.url);
    expect(response.status).toBe(503);
    const html = await response.text();
    expect(html).toContain('npm run build:web');
    expect(html).toContain('restart the server');
});
