import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { appAssets } from '../../src/app-assets.ts';
import { buildLibBundle } from '../../src/lib-bundle.ts';
import { createRouter } from '../../src/routing.ts';
import { listen } from '../util/listen.ts';
import { createDataRoot } from '../util/test-server.ts';

test.for(['scripts', 'shared/engine'])('imports from %s are immutable', async (folder, { onTestFinished }) => {
    const root = createDataRoot();
    onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }));
    const publicRoot = path.join(root, 'public');
    fs.mkdirSync(path.join(publicRoot, 'css'), { recursive: true });
    const dir = folder === 'scripts' ? path.join(publicRoot, 'scripts') : path.join(root, folder);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(publicRoot, 'index.html'), '__APP__/script.js');
    fs.writeFileSync(path.join(publicRoot, 'login.html'), '__APP__/login.js');
    const child = path.join(dir, 'child.js');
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
    const url = new URL(folder + '/child.js', entry);
    fs.writeFileSync(path.join(publicRoot, 'css', 'user.css'), 'custom');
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
    expect(await (await fetch(new URL(folder + '/child.js', next))).text()).toBe('new');
});
