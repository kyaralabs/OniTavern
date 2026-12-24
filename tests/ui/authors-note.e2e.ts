import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { connectToMock, readChats, SERAPHINA } from '../journeys/journey-utils.ts';
import { expect, test } from '../util/e2e-fixtures.ts';

test.use({ viewport: { width: 390, height: 844 } });

async function openNote(page: Page) {
    await page.getByRole('button', { name: 'Chat options' }).click();
    await page.getByRole('button', { name: 'Author’s Note' }).click();
    return page.getByRole('dialog', { name: 'Author’s Note' });
}

test('changing note defaults keeps the current chat and retries only the failed settings save', async ({
    page,
    server,
    mock,
}) => {
    connectToMock(server, mock);
    const character = { name: SERAPHINA.chatFolder, prompt: 'Old', position: 1, useChara: false, extra: 7 };
    const other = { name: 'Mira', prompt: 'Rain' };
    const note = {
        default: 'Stay quiet.',
        defaultInterval: 3,
        defaultPosition: 1,
        defaultDepth: 7,
        defaultRole: 2,
        chara: [other, character],
        custom: true,
    };
    server.changeSettings(({ extension_settings }) => (extension_settings.note = note));
    const dir = path.join(server.userDir, 'chats', SERAPHINA.chatFolder);
    fs.mkdirSync(dir, { recursive: true });
    const metadata = { integrity: 'original', note_interval: 0, custom: { keep: true } };
    const header = JSON.stringify({ chat_metadata: metadata });
    fs.writeFileSync(path.join(dir, 'Voyage.jsonl'), header + '\n{"name":"Seraphina","mes":"Welcome."}');
    await page.goto('/next#chat?file=Voyage&avatar=default_Seraphina.png');
    const composer = page.getByRole('textbox', { name: 'Message' });
    await composer.fill('Draft for later');
    const editor = await openNote(page);
    await expect(editor.getByLabel('Chat note', { exact: true })).toHaveValue(note.default);
    await editor.getByText('Advanced', { exact: true }).click();
    await expect(editor.getByLabel('Interval', { exact: true })).toHaveValue('0');
    await editor.getByLabel('Scan notes for lore').check();
    await editor.getByText('Character note', { exact: true }).click();
    await editor.getByLabel('Use character note').check();
    await editor.getByLabel('Private note').fill('Keep watch.');
    await editor.getByLabel('Combine with chat note').selectOption('2');
    await editor.getByText('New chat defaults', { exact: true }).click();
    await editor.getByLabel('Default note').fill('Speak up.');

    let chatWrites = 0;
    page.on('request', (request) => {
        if (request.url().endsWith('/api/chats/save')) chatWrites++;
    });
    await page.route('**/api/settings/save', (route) => route.fulfill({ status: 503 }), { times: 1 });
    const save = editor.getByRole('button', { name: 'Save changes' });
    await save.click();
    await expect(editor.getByRole('alert')).toBeVisible();
    await expect(editor.getByLabel('Default note')).toHaveValue('Speak up.');
    const chats = () => readChats(server, SERAPHINA.chatFolder);
    expect(chats()[0].header.chat_metadata).toMatchObject({ ...metadata, note_prompt: note.default });
    await save.click();
    await expect(editor).toBeHidden();
    expect(chatWrites).toBe(1);
    await expect(composer).toHaveValue('Draft for later');
    const saved = JSON.parse(fs.readFileSync(path.join(server.userDir, 'settings.json'), 'utf8'));
    expect(saved.extension_settings.note).toMatchObject({
        ...note,
        allowWIScan: true,
        default: 'Speak up.',
        chara: [other, { ...character, prompt: 'Keep watch.', position: 2, useChara: true }],
    });

    await composer.clear();
    await page.getByRole('button', { name: 'Chat options' }).click();
    await page.getByRole('button', { name: 'New chat with Seraphina' }).click();
    await expect(page).not.toHaveURL(/file=Voyage/);
    expect(chats().find((chat) => chat.file !== 'Voyage.jsonl')?.header.chat_metadata).toMatchObject({
        note_prompt: 'Speak up.',
        note_interval: 3,
        note_position: 1,
        note_depth: 7,
        note_role: 2,
    });
});

test('retrying a chat note keeps the edited text and counts down to the next interval', async ({ page, server }) => {
    const dir = path.join(server.userDir, 'chats', SERAPHINA.chatFolder);
    fs.mkdirSync(dir, { recursive: true });
    const header = JSON.stringify({ chat_metadata: { integrity: 'original', note_interval: 3 } });
    const rows = Array.from({ length: 4 }, () => JSON.stringify({ name: 'User', is_user: true, mes: 'Go on.' }));
    fs.writeFileSync(path.join(dir, 'Journey.jsonl'), [header, ...rows].join('\n'));
    await page.goto('/next#chat?file=Journey&avatar=default_Seraphina.png');
    const editor = await openNote(page);
    await expect(editor.getByText('After 2 more messages from you')).toBeVisible();
    const text = editor.getByLabel('Chat note', { exact: true });
    await text.fill('Speak softly.');
    await page.route('**/api/chats/save', (route) => route.fulfill({ status: 503 }), { times: 1 });
    const save = editor.getByRole('button', { name: 'Save changes' });
    await save.click();
    await expect(editor.getByRole('alert')).toContainText('Could not save');
    await expect(text).toHaveValue('Speak softly.');
    await text.fill('Whisper.');
    await save.click();
    await expect(editor).toBeHidden();
    expect(readChats(server, SERAPHINA.chatFolder)[0].header.chat_metadata).toMatchObject({
        note_interval: 3,
        note_prompt: 'Whisper.',
    });
});

test('changing just the group note role patches the header and keeps an explicitly blank note', async ({
    page,
    server,
}) => {
    server.changeSettings(({ extension_settings }) => (extension_settings.note = { default: 'Use plain language.' }));
    const id = '1700000000001';
    const group = { id: '1700000000000', name: 'Crew', chat_id: id, chats: [id] };
    fs.writeFileSync(path.join(server.userDir, 'groups', group.id + '.json'), JSON.stringify(group));
    const file = path.join(server.userDir, 'group chats', id + '.jsonl');
    const metadata = { integrity: 'crew', note_prompt: '', note_role: 0, world_info: 'Eldoria' };
    const rows = Array.from({ length: 32 }, (_, i) => JSON.stringify({ name: 'Bram', mes: 'Day ' + i }));
    fs.writeFileSync(file, [JSON.stringify({ chat_metadata: metadata }), ...rows].join('\n'));
    await page.goto('/next#chat?file=' + id + '&group=' + group.id);
    const editor = await openNote(page);
    await expect(editor.getByLabel('Chat note', { exact: true })).toHaveValue('');
    await expect(editor.getByText('Character note', { exact: true })).toHaveCount(0);
    await editor.getByText('Advanced', { exact: true }).click();
    await editor.getByLabel('Role', { exact: true }).selectOption('1');
    const patched = page.waitForResponse('**/api/chats/patch');
    await editor.getByRole('button', { name: 'Save changes' }).click();
    const patch = await patched;
    expect(patch.ok()).toBe(true);
    expect(patch.request().postDataJSON()).toMatchObject({ offset: rows.length, messages: [] });
    const [header, ...messages] = fs.readFileSync(file, 'utf8').split('\n');
    expect(JSON.parse(header).chat_metadata).toMatchObject({ ...metadata, note_role: 1 });
    expect(messages).toEqual(rows);
});
