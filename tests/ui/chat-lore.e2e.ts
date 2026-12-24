import fs from 'node:fs';
import path from 'node:path';
import { connectToMock, readChats, SERAPHINA } from '../journeys/journey-utils.ts';
import { expect, test } from '../util/e2e-fixtures.ts';

test('a chat lorebook survives a save retry and applies to the next turn only in that chat', async ({
    page,
    server,
    mock,
}) => {
    connectToMock(server, mock);
    const entry = { uid: 0, key: [], constant: true, order: 10, content: 'The reef is a sleeping dragon.' };
    fs.writeFileSync(path.join(server.userDir, 'worlds', 'Tides.json'), JSON.stringify({ entries: { 0: entry } }));
    const dir = path.join(server.userDir, 'chats', SERAPHINA.chatFolder);
    fs.mkdirSync(dir, { recursive: true });
    const metadata = { integrity: 'original', persona: 'user-default.png', custom: { keep: true } };
    const header = { chat_metadata: { ...metadata, world_info: 'Missing' }, custom: 42 };
    const greeting = { name: 'Seraphina', mes: 'Welcome aboard.' };
    const file = path.join(dir, 'Voyage.jsonl');
    const original = [header, greeting].map((row) => JSON.stringify(row)).join('\n');
    fs.writeFileSync(file, original);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/next#chat?file=Voyage&avatar=default_Seraphina.png');
    const composer = page.getByRole('textbox', { name: 'Message' });
    const options = page.getByRole('button', { name: 'Chat options' });
    const book = page.getByLabel('Chat lorebook');
    await composer.fill('Where are we?');
    await options.click();
    await expect(book).toHaveValue('Missing');
    await page.route('**/api/chats/save', (route) => route.fulfill({ status: 503 }), { times: 1 });
    await book.selectOption('Tides');
    await expect(page.getByRole('alert')).toContainText('Could not save');
    await expect(composer).toHaveValue('Where are we?');
    const send = page.getByRole('button', { name: 'Send', exact: true });
    await expect(send).toBeDisabled();
    expect(fs.readFileSync(file, 'utf8')).toBe(original);
    await page.getByRole('button', { name: 'Retry save' }).click();
    await expect(send).toBeEnabled();
    expect(readChats(server, SERAPHINA.chatFolder)[0]).toMatchObject({
        header: { ...header, chat_metadata: { ...metadata, world_info: 'Tides' } },
        messages: [greeting],
    });
    await send.click();
    await expect(page.getByRole('article')).toHaveCount(3);
    expect(JSON.stringify(mock.generations[0].body?.messages)).toContain(entry.content);

    await options.click();
    await page.getByRole('button', { name: 'New chat with Seraphina' }).click();
    await expect(page.getByRole('article')).toHaveCount(1);
    await options.click();
    await expect(book).toHaveValue('');
});

test('linking and unlinking a group lorebook keeps a headerless history and patches just the header', async ({
    page,
    server,
}) => {
    const id = '1700000000001';
    const group = { id: '1700000000000', name: 'Crew', chat_id: id };
    fs.writeFileSync(path.join(server.userDir, 'groups', group.id + '.json'), JSON.stringify(group));
    const file = path.join(server.userDir, 'group chats', id + '.jsonl');
    const rows = Array.from({ length: 32 }, (_, i) => JSON.stringify({ name: 'Bram', mes: 'Day ' + i }));
    fs.writeFileSync(file, rows.join('\n'));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/next#chat?file=' + id + '&group=' + group.id);
    const options = page.getByRole('button', { name: 'Chat options' });
    const book = page.getByLabel('Chat lorebook');
    await options.click();
    const saved = page.waitForResponse('**/api/chats/group/save');
    await book.selectOption('Eldoria');
    expect((await saved).ok()).toBe(true);
    const [header, ...messages] = fs.readFileSync(file, 'utf8').split('\n');
    expect(messages).toEqual(rows);
    const { integrity, world_info } = JSON.parse(header).chat_metadata;
    expect(world_info).toBe('Eldoria');
    expect(integrity).toBeTruthy();

    await page.reload();
    await options.click();
    await expect(book).toHaveValue('Eldoria');
    const patched = page.waitForResponse('**/api/chats/patch');
    await book.selectOption('');
    const patch = await patched;
    expect(patch.ok()).toBe(true);
    expect(patch.request().postDataJSON()).toMatchObject({ offset: rows.length, messages: [] });
    const [updated, ...rest] = fs.readFileSync(file, 'utf8').split('\n');
    expect(JSON.parse(updated).chat_metadata).toEqual({ integrity });
    expect(rest).toEqual(rows);
});
