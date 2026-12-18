import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { expect, test, vi } from 'vitest';

import { ApiClient, createDataRoot, startServer } from '../util/test-server.js';

test('a second download of the same asset can break off without spoiling the first', async ({ onTestFinished }) => {
    const dataRoot = createDataRoot();
    const host = http.createServer();
    onTestFinished(() => {
        host.closeAllConnections();
        host.close();
        fs.rmSync(dataRoot, { recursive: true, force: true });
    });

    host.listen(0, '127.0.0.1');
    await once(host, 'listening');
    const { port } = /** @type {import('node:net').AddressInfo} */ (host.address());
    const url = `http://127.0.0.1:${port}/song`;
    const server = await startServer({ dataRoot, env: { SILLYTAVERN_WHITELISTIMPORTDOMAINS: '["127.0.0.1"]' } });
    onTestFinished(() => server.stop());
    const api = await new ApiClient(server.url).init();
    const assets = path.join(dataRoot, 'default-user', 'assets');
    const temp = path.join(assets, 'temp');
    const installed = path.join(assets, 'bgm', 'rain.mp3');

    /** @param {string} part Bytes to send before holding the rest of the response */
    async function begin(part) {
        const requested = once(host, 'request');
        const status = api.post('/api/assets/download', { url, category: 'bgm', filename: 'rain.mp3' }).then(
            (result) => result.status,
            (error) => error,
        );
        const [, response] = await requested;
        response.write(part);
        // Wait until the bytes have reached disk so the two downloads really overlap.
        await vi.waitFor(
            () => {
                const contents = fs.readdirSync(temp).map((name) => fs.readFileSync(path.join(temp, name), 'utf8'));
                expect(contents).toContain(part);
            },
            { timeout: 5000 },
        );
        return { status, response };
    }

    const first = await begin('first ');
    const second = await begin('incomplete');
    first.response.end('song');
    expect(await first.status).toBe(200);
    expect(fs.readFileSync(installed, 'utf8')).toBe('first song');

    second.response.destroy();
    expect(await second.status).toBe(500);
    expect(fs.readFileSync(installed, 'utf8')).toBe('first song');
    expect(fs.readdirSync(temp)).toEqual([]);
}, 30_000);
