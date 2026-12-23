import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '../util/e2e-fixtures.ts';
import { connectToMock, readChats, SERAPHINA } from '../journeys/journey-utils.ts';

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
    await page.getByRole('button', { name: 'Chats with Seraphina' }).click();
    await page.getByRole('button', { name: 'New chat with Seraphina' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(greeting).toContainText('You wake with a start');
    expect(page.url()).not.toBe(url);
    expect(chats()).toHaveLength(2);
    expect(chats()).toContainEqual(first);
});

test('a failed lorebook read keeps the draft until a retry sends Seraphina’s lore', async ({ page, server, mock }) => {
    connectToMock(server, mock);
    await page.goto('/next');
    await page.getByRole('button', { name: 'Choose a character' }).click();
    await page.getByRole('button', { name: 'Seraphina', exact: true }).click();
    const composer = page.getByRole('textbox', { name: 'Message' });
    const send = page.getByRole('button', { name: 'Send', exact: true });
    const question = 'Can you tell me about the glade?';
    await composer.fill(question);
    const original = readChats(server, SERAPHINA.chatFolder);
    await page.route('**/api/worldinfo/get', (route) => route.fulfill({ status: 503 }), { times: 1 });
    await send.click();
    await expect(page.getByRole('alert')).toContainText('Could not read lorebook Eldoria');
    await expect(composer).toHaveValue(question);
    expect(mock.generations).toHaveLength(0);
    expect(readChats(server, SERAPHINA.chatFolder)).toEqual(original);

    await send.click();
    await expect(page.getByRole('article')).toHaveCount(3);
    expect(JSON.stringify(mock.generations[0].body?.messages)).toContain('This is my forest glade');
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
    // Imported cards can have filenames unrelated to the name shown in Characters.
    const card = new URL('../fixtures/golden-data/default-user/characters/Old Tom.png', import.meta.url);
    fs.copyFileSync(card, path.join(server.userDir, 'characters', 'sailor.png'));
    const sailor = path.join(server.userDir, 'chats', 'sailor');
    fs.mkdirSync(sailor);
    fs.writeFileSync(path.join(sailor, 'Shore leave.jsonl'), other);
    await page.goto('/next');
    await page.getByRole('link', { name: /Other/ }).click();
    const chats = page.getByRole('button', { name: 'Chats', exact: true });
    const drawer = page.getByRole('dialog', { name: 'Chats', exact: true });
    await chats.click();
    const search = drawer.getByRole('searchbox');
    await search.fill('old tom');
    await search.press('Enter');
    await expect(drawer.getByRole('link', { name: /Shore leave/ })).toContainText('Old Tom');
    await expect(drawer.getByRole('link', { name: /At dusk/ })).toHaveCount(0);
    await drawer.getByRole('button', { name: 'With Seraphina', exact: true }).click();
    await search.fill('no such message');
    await search.press('Enter');
    await expect(drawer.getByText('No matching chats.')).toBeVisible();
    await search.fill('lantern');
    await search.press('Enter');
    await expect(drawer.getByRole('link', { name: /Other/ })).toHaveCount(0);
    await drawer.getByRole('link', { name: /At dusk/ }).click();
    await expect(page.getByRole('article').last()).toContainText('Thanks.');
    const options = drawer.getByRole('button', { name: 'Chat options' });
    await chats.click();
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
    await chats.click();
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

const logHeader = { chat_metadata: { integrity: 'original', kept: 42 }, custom: 'logbook' };
const opening = { name: 'Ivy', is_user: true, mes: 'Which way?' };
const answer = {
    name: 'Seraphina',
    mes: 'West.',
    swipe_id: 1,
    swipes: ['East.', 'West.'],
    swipe_info: [{ extra: { kept: 1 } }, { send_date: '2025-06-02', extra: { kept: 3 } }],
    extra: { kept: 2 },
};
const later = { name: 'Ivy', is_user: true, mes: 'Set sail.' };

function seedCrossing(userDir: string) {
    const dir = path.join(userDir, 'chats', SERAPHINA.chatFolder);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'Crossing.jsonl');
    fs.writeFileSync(file, [logHeader, opening, answer, later].map((row) => JSON.stringify(row)).join('\n'));
    return file;
}

test('a checkpoint and a branch keep the selected swipe and leave later messages in the parent', async ({
    page,
    server,
}) => {
    seedCrossing(server.userDir);
    await page.goto('/next');
    await page.getByRole('link', { name: /Crossing/ }).click();
    const messages = page.getByRole('article');
    const middle = messages.nth(1);
    const actions = middle.getByRole('button', { name: 'Message actions' });
    await actions.click();
    await page.getByRole('menuitem', { name: 'Create checkpoint' }).click();
    const dialog = page.getByRole('dialog', { name: 'Create checkpoint' });
    await dialog.getByRole('textbox', { name: 'Checkpoint name' }).fill('Safe harbor');
    await dialog.getByRole('button', { name: 'Create checkpoint' }).click();
    const checkpoint = middle.getByRole('button', { name: 'Open checkpoint' });
    await expect(checkpoint).toBeVisible();
    await expect(messages.last()).toContainText(later.mes);
    await actions.click();
    await page.getByRole('menuitem', { name: 'Branch from here' }).click();
    await expect(messages).toHaveCount(2);
    const branch = new URLSearchParams(new URL(page.url()).hash.split('?')[1]).get('file');
    await page.getByRole('button', { name: 'Back to parent' }).click();
    await expect(messages.last()).toContainText(later.mes);
    await checkpoint.click();
    await expect(page).toHaveURL(/file=Safe\+harbor\b/);
    await expect(messages).toHaveCount(2);
    await expect(middle).toContainText(answer.mes);

    const chats = readChats(server, SERAPHINA.chatFolder);
    expect(chats).toHaveLength(3);
    const parent = chats.find((chat) => chat.file === 'Crossing.jsonl');
    expect(parent).toMatchObject({ header: logHeader, messages: [opening, answer, later] });
    const linked = { bookmark_link: 'Safe harbor', branches: [branch] };
    expect(parent?.messages[1]).toMatchObject({
        extra: linked,
        swipe_info: [answer.swipe_info[0], { extra: linked }],
    });
    for (const chat of chats.filter((chat) => chat !== parent)) {
        expect(chat.header).toMatchObject({
            custom: logHeader.custom,
            chat_metadata: { kept: 42, main_chat: 'Crossing', integrity: expect.any(String) },
        });
        expect(chat.messages).toMatchObject([opening, answer]);
    }
    const ids = chats.map(({ header: { chat_metadata } }) => 'integrity' in chat_metadata && chat_metadata.integrity);
    expect(new Set(ids).size).toBe(3);
});

test('restoring a backup opens an independent chat and leaves both source files intact', async ({ page, server }) => {
    const current = seedCrossing(server.userDir);
    const original = fs.readFileSync(current, 'utf8');
    const backup = path.join(server.userDir, 'backups', 'chat_seraphina_20250602-102530.jsonl');
    const archived = { ...opening, mes: 'Where did the sun set?' };
    const branchHeader = { ...logHeader, chat_metadata: { ...logHeader.chat_metadata, main_chat: 'Crossing' } };
    const saved = [branchHeader, archived, answer].map((row) => JSON.stringify(row)).join('\r\n');
    fs.mkdirSync(path.dirname(backup), { recursive: true });
    fs.writeFileSync(backup, saved);
    await page.goto('/next');
    await page.getByRole('link', { name: /Crossing/ }).click();
    await page.getByRole('button', { name: 'Chats', exact: true }).click();
    await page.getByRole('button', { name: 'Chat options' }).click();
    await page.getByRole('button', { name: 'Restore backup' }).click();
    await page.getByRole('button', { name: /chat_seraphina_20250602-102530/ }).click();
    await page.getByRole('button', { name: 'Restore as new chat' }).click();
    await expect(page.getByRole('article').first()).toContainText(archived.mes);
    const chats = readChats(server, SERAPHINA.chatFolder);
    expect(chats).toHaveLength(2);
    const copy = chats.find((chat) => chat.file !== 'Crossing.jsonl');
    expect(copy?.header).toEqual({ ...logHeader, chat_metadata: { kept: 42, integrity: expect.any(String) } });
    expect(copy?.header).not.toHaveProperty('chat_metadata.integrity', 'original');
    expect(copy?.messages).toEqual([archived, answer]);
    expect(fs.readFileSync(current, 'utf8')).toBe(original);
    expect(fs.readFileSync(backup, 'utf8')).toBe(saved);
});
