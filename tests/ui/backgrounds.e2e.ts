import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SERAPHINA, connectToMock, replyInTurn } from '../journeys/journey-utils.ts';
import { expect, test } from '../util/e2e-fixtures.ts';

test('a chat lock survives reload, AI selection and unlocking without changing the global image', async ({
    page,
    server,
    mock,
}) => {
    connectToMock(server, mock);
    const directory = join(server.userDir, 'chats', SERAPHINA.chatFolder);
    mkdirSync(directory, { recursive: true });
    const file = join(directory, 'Pier.jsonl');
    const message = '{"name":"Seraphina","mes":"Welcome!"}';
    writeFileSync(file, '{"chat_metadata":{"integrity":"original"}}\n' + message);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const global = () => JSON.parse(readFileSync(join(server.userDir, 'settings.json'), 'utf8')).background;
    const background = page.locator('#bg1');
    await page.goto('/next#settings?file=Pier&avatar=' + SERAPHINA.chatFolder + '.png');
    await button('Background').click();
    await button('Use bedroom clean.jpg').click();
    await expect(background).toHaveCSS('background-image', /bedroom%20clean\.jpg/);
    const saved = global();
    await button('Lock to chat').click();
    await button('Use bedroom red.jpg').click();
    await expect(background).toHaveCSS('background-image', /bedroom%20red\.jpg/);
    await expect(button('Unlock')).toBeEnabled();
    await page.reload();
    await expect(background).toHaveCSS('background-image', /bedroom%20red\.jpg/);
    await button('Background').click();
    await button('Background options').click();
    replyInTurn(mock, ['tavern day']);
    await button('Ask AI to choose').click();
    await expect(background).toHaveCSS('background-image', /tavern%20day\.jpg/);
    await button('Unlock').click();
    await expect(background).toHaveCSS('background-image', /bedroom%20clean\.jpg/);
    await expect(button('Lock to chat')).toBeEnabled();
    expect(global()).toEqual(saved);
    const [header, reply] = readFileSync(file, 'utf8').trim().split('\n');
    expect(JSON.parse(header).chat_metadata).not.toHaveProperty('custom_background');
    expect(reply).toBe(message);
});

test('a duplicate background upload never replaces the existing image', async ({ page, server }) => {
    const folder = join(server.userDir, 'backgrounds');
    const name = 'bedroom clean.jpg';
    const original = readFileSync(join(folder, name));
    await page.goto('/next#settings');
    await page.getByRole('button', { name: 'Background', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Upload', exact: true })).toBeEnabled();
    await page.getByLabel('Background files').setInputFiles({
        name,
        mimeType: 'image/jpeg',
        buffer: readFileSync(join(folder, 'bedroom red.jpg')),
    });
    await expect(page.getByRole('alert')).toContainText('already exists');
    expect(readFileSync(join(folder, name)).equals(original)).toBe(true);
});
