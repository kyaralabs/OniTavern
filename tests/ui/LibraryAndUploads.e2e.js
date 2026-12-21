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

test('large Unicode saves round-trip in order, even when the next save is plain', async ({ page, server }) => {
    await openApp(page);
    const api = await new ApiClient(server.url).init();
    /** @type {string[]} */
    const encodings = [];
    page.on('request', (request) => {
        if (request.url().endsWith('/api/chats/group/save'))
            encodings.push(request.headers()['content-encoding'] ?? 'plain');
    });
    const large = '海'.repeat(100_000);
    await page.evaluate(async (large) => {
        const { sendChatWrite } = await import('/scripts/request-compression.js');
        const { getRequestHeaders } = await import('/script.js');
        /** @param {string} id @param {string} mes */
        const save = (id, mes) =>
            sendChatWrite('/api/chats/group/save', {
                method: 'POST',
                headers: getRequestHeaders(),
                body: JSON.stringify({ id, chat: [{ chat_metadata: {} }, { mes }] }),
            });
        await Promise.all([save('original', large), save('edited', large), save('edited', 'latest')]);
        Reflect.deleteProperty(window, 'CompressionStream');
        await save('fallback', large);
    }, large);
    expect(encodings).toEqual(['gzip', 'gzip', 'plain', 'plain']);
    for (const id of ['original', 'edited', 'fallback']) {
        const chat = await api.postJson('/api/chats/group/get', { id });
        expect(chat[1].mes).toBe(id === 'edited' ? 'latest' : large);
    }
});
