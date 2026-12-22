import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '../util/e2e-fixtures.js';
import { restoreGoldenData } from './golden-utils.js';
import { openGoldenApp, openChat, runScript } from './legacy-actions.js';

test('/ask writes only to the original chat', async ({ page, server, mock }) => {
    restoreGoldenData(server.dataRoot, mock.url);
    await openGoldenApp(page);
    await openChat(page, { avatar: 'Vela.png' });
    const other = path.join(server.userDir, 'chats', 'Mira');
    const snapshot = () =>
        fs
            .readdirSync(other)
            .sort()
            .map((f) => fs.readFileSync(path.join(other, f), 'utf8'));
    const before = snapshot();
    const writes = /** @type {string[]} */ ([]);
    page.on('request', (req) => {
        if (/chats\/(save|patch)$/.test(req.url())) writes.push(req.postDataJSON().avatar_url);
    });
    await runScript(page, '/ask name=Mira Which way?');
    expect(mock.generations).toHaveLength(1);
    expect(snapshot()).toEqual(before);
    expect(writes.length).toBeGreaterThan(0);
    expect(new Set(writes)).toEqual(new Set(['Vela.png']));
});
