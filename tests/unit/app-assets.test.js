import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { appAssets } from '../../src/app-assets.ts';
import { buildLibBundle } from '../../src/lib-bundle.ts';
import { createRouter } from '../../src/routing.ts';
import { listen } from '../util/listen.js';
import { createDataRoot } from '../util/test-server.js';

test('a change to a transitive import invalidates the page and never changes the bytes under an old URL', async ({
    onTestFinished,
}) => {
    const root = createDataRoot();
    onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }));
    fs.mkdirSync(path.join(root, 'scripts'));
    fs.mkdirSync(path.join(root, 'css'));
    fs.writeFileSync(path.join(root, 'index.html'), '__APP__/script.js');
    fs.writeFileSync(path.join(root, 'login.html'), '__APP__/login.js');
    fs.writeFileSync(path.join(root, 'script.js'), 'import "./scripts/child.js"');
    const child = path.join(root, 'scripts', 'child.js');
    fs.writeFileSync(child, 'old');
    const bundle = await buildLibBundle();
    let assets = appAssets(root, bundle);
    const router = createRouter();
    router.get('/', (c) => assets.index(c));
    router.get('/_app/*', (c) => assets.asset(c));
    const server = await listen(router);
    onTestFinished(server.close);

    const first = await fetch(server.url);
    const headers = { 'If-None-Match': first.headers.get('etag'), 'Cache-Control': 'max-age=0' };
    const entry = new URL(await first.text(), server.url);
    const url = new URL('./scripts/child.js', entry);
    fs.writeFileSync(path.join(root, 'css', 'user.css'), 'custom');
    assets = appAssets(root, bundle);
    expect((await fetch(server.url, { headers })).status).toBe(304);
    expect((await fetch(new URL('./css/user.css', entry))).status).toBe(404);

    fs.writeFileSync(child, 'new');
    const old = await fetch(url);
    expect(old.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(await old.text()).toBe('old');

    assets = appAssets(root, bundle);
    const updated = await fetch(server.url, { headers });
    expect(updated.status).toBe(200);
    const next = new URL(await updated.text(), server.url);
    expect((await fetch(url)).status).toBe(404);
    expect(await (await fetch(new URL('./scripts/child.js', next))).text()).toBe('new');
});
