import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '../util/e2e-fixtures.ts';
import { readChats, SERAPHINA } from '../journeys/journey-utils.ts';

test('a phone can start its first chat and keep it when starting another', async ({ page, server }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/next');
    await page.getByRole('button', { name: 'Choose a character' }).click();
    await page.getByRole('button', { name: 'Seraphina', exact: true }).click();
    const greeting = page.getByRole('article').locator('em').first();
    await expect(greeting).toContainText('You wake with a start');
    const chats = () => readChats(server, SERAPHINA.chatFolder);
    const [first] = chats();
    const url = page.url();
    await page.getByRole('button', { name: 'Chat history' }).click();
    await page.getByRole('button', { name: 'New chat with Seraphina' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(greeting).toContainText('You wake with a start');
    expect(page.url()).not.toBe(url);
    expect(chats()).toHaveLength(2);
    expect(chats()).toContainEqual(first);
});

test('search, rename, export and delete act on the selected file and preserve the other chat', async ({
    page,
    server,
}) => {
    const dir = path.join(server.userDir, 'chats', SERAPHINA.chatFolder);
    fs.mkdirSync(dir, { recursive: true });
    const header = '{"chat_metadata":{"integrity":"original","kept":42}}';
    const original = [
        header,
        '{"name":"Seraphina","mes":"<BOT> offers a lantern."}',
        '{"name":"Ivy","mes":"Thanks."}',
    ].join('\r\n');
    const other = [header, '{"name":"Ivy","mes":"A different conversation."}'].join('\n');
    fs.writeFileSync(path.join(dir, 'At dusk.jsonl'), original);
    fs.writeFileSync(path.join(dir, 'Other.jsonl'), other);
    await page.goto('/next');
    await page.getByRole('link', { name: /Other/ }).click();
    await page.getByRole('button', { name: 'Search chats' }).click();
    const search = page.getByRole('searchbox');
    await search.fill('lantern');
    await search.press('Enter');
    const drawer = page.getByRole('dialog');
    await expect(drawer.getByRole('link', { name: /Other/ })).toHaveCount(0);
    await drawer.getByRole('link', { name: /At dusk/ }).click();
    await expect(page.getByRole('article').last()).toContainText('Thanks.');
    const options = page.getByRole('button', { name: 'Chat options' });
    await options.click();
    await page.getByRole('button', { name: 'Rename chat' }).click();
    const title = page.getByRole('textbox', { name: 'Chat title' });
    await title.fill('Other');
    await page.getByRole('button', { name: 'Rename', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('Could not rename');
    await title.fill('Log #2 + notes.v2');
    await page.getByRole('button', { name: 'Rename', exact: true }).click();
    await expect(page).toHaveURL(/file=Log\+%232\+%2B\+notes\.v2/);
    await page.reload();
    await expect(page.getByRole('article').first()).toContainText('Seraphina offers a lantern.');
    await options.click();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export JSONL' }).click();
    expect(fs.readFileSync(await (await download).path(), 'utf8')).toBe(original);
    await options.click();
    await page.getByRole('button', { name: 'Delete chat' }).click();
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(page.getByRole('link', { name: /Other/ })).toBeVisible();
    expect(fs.readdirSync(dir)).toEqual(['Other.jsonl']);
    expect(fs.readFileSync(path.join(dir, 'Other.jsonl'), 'utf8')).toBe(other);
});
