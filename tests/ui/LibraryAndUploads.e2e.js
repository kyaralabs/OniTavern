import fs from 'node:fs';
import path from 'node:path';
import { test, expect, openApp } from '../util/e2e-fixtures.js';
import { ApiClient } from '../util/test-server.js';

test('compact cards match the full list before any character is selected', async ({ page, server }) => {
    for (const name of ['Mira.png', 'Old Tom.png']) {
        fs.copyFileSync(
            path.join('tests/fixtures/golden-data/default-user/characters', name),
            path.join(server.userDir, 'characters', name),
        );
    }
    const api = await new ApiClient(server.url).init();
    const full = await api.postJson('/api/characters/all');
    const response = page.waitForResponse('**/api/characters/all?compact=true');
    await openApp(page);
    const list = await (await response).json();
    const mira = list.find((card) => card.name === 'Mira');
    expect(mira).not.toHaveProperty('data');
    expect(mira).not.toHaveProperty('description');
    const result = await page.evaluate(async () => {
        const { characters } = await import('/script.js');
        const { fuzzySearchCharacters } = await import('/scripts/power-user.js');
        const { executeSlashCommandsWithOptions } = await import('/scripts/slash-commands.js');
        return {
            characters,
            matches: fuzzySearchCharacters('Saltmere').map(({ item }) => item.name),
            description: (await executeSlashCommandsWithOptions('/char-get char=Mira field=description')).pipe,
            tags: (await executeSlashCommandsWithOptions('/char-get char=Mira field=tags')).pipe,
        };
    });
    expect(result.characters).toEqual(full);
    expect(result.matches).toContain('Mira');
    expect(result.description).toContain('Saltmere');
    expect(result.tags).toBe('lighthouse, golden');
});

test('a large Unicode save and the following small edit reach the server in order', async ({ page, server }) => {
    await openApp(page);
    const api = await new ApiClient(server.url).init();
    const url = '/api/chats/group/save';
    const id = 'expedition';
    /** @type {string[]} */
    const encodings = [];
    page.on('request', (request) => {
        if (request.url().endsWith(url)) encodings.push(request.headers()['content-encoding'] ?? 'plain');
    });
    const large = '海'.repeat(100_000);
    const saved = await page.evaluate(
        async ({ url, id, large }) => {
            const { sendSave } = await import('/scripts/request-compression.js');
            const { getRequestHeaders } = await import('/script.js');
            /** @param {string} mes */
            const save = (mes) =>
                sendSave(url, {
                    method: 'POST',
                    headers: getRequestHeaders(),
                    body: JSON.stringify({ id, chat: [{ chat_metadata: {} }, { mes }] }),
                });
            const first = await save(large);
            const firstChat = await fetch('/api/chats/group/get', {
                method: 'POST',
                headers: getRequestHeaders(),
                body: JSON.stringify({ id }),
            });
            const rows = await firstChat.json();
            const edits = await Promise.all([save(large + '!'), save('latest')]);
            return first.ok && rows[1].mes === large && edits.every((response) => response.ok);
        },
        { url, id, large },
    );
    expect(saved).toBe(true);
    expect(encodings).toEqual(['gzip', 'gzip', 'plain']);
    expect(await api.postJson('/api/chats/group/get', { id })).toEqual([{ chat_metadata: {} }, { mes: 'latest' }]);
});

test('a browser without gzip can still save a large chat', async ({ page }) => {
    await page.addInitScript(() => Reflect.deleteProperty(window, 'CompressionStream'));
    await openApp(page);
    const request = page.waitForRequest('**/api/chats/group/save');
    const ok = await page.evaluate(async () => {
        const { sendSave } = await import('/scripts/request-compression.js');
        const { getRequestHeaders } = await import('/script.js');
        return (
            await sendSave('/api/chats/group/save', {
                method: 'POST',
                headers: getRequestHeaders(),
                body: JSON.stringify({ id: 'plain', chat: [{ chat_metadata: {} }, { mes: 'A'.repeat(300_000) }] }),
            })
        ).ok;
    });
    expect(ok).toBe(true);
    expect((await request).headers()['content-encoding']).toBeUndefined();
});
