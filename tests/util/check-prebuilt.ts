// Run from the extracted archive or inside the production container, with no test dependencies.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const origin = 'http://127.0.0.1:8000';
for (let attempt = 0; attempt < 60; attempt++) {
    if (await fetch(origin).catch(() => null)) break;
    await delay(1000);
}

async function get(path: string) {
    const response = await fetch(origin + path);
    assert.equal(response.status, 200, path);
    return response.text();
}

assert.equal(fs.existsSync('node_modules/vite'), false);
const index = await get('/');
const shared = index.match(/"#shared\/"\s*:\s*"(\/_app\/[^"]+\/)"/);
assert.ok(shared, 'missing shared module prefix');
assert.ok(await get(shared[1] + 'settings.js'));
await get('/lib.js');
const html = await get('/next');
const script = html.match(/src="(\/_app\/ui\/assets\/[^"]+\.js)"/);
assert.ok(script, 'missing preview entry script');
assert.ok(await get(script[1]));
