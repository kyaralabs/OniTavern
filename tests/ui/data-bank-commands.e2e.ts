import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { connectToMock, readChats, SERAPHINA } from '../journeys/journey-utils.ts';
import { expect, test } from '../util/e2e-fixtures.ts';

test('a refused Data Bank update keeps the disabled file until the replacement is saved', async ({
    page,
    server,
    mock,
}) => {
    connectToMock(server, mock);
    await page.goto('/next#chat?file=Temporary+chat&avatar=');
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    const run = page.getByRole('button', { name: 'Run command' });
    const idle = page.getByRole('button', { name: 'Send', exact: true });
    const read = () => JSON.parse(readFileSync(join(server.userDir, 'settings.json'), 'utf8')).extension_settings;
    await composer.fill('/db-add source=global name=notes Original text | /db-disable source=global notes');
    await run.click();
    await expect(idle).toBeVisible();
    const before = read();
    const original: string = before.attachments[0].url;
    expect(before.disabled_attachments).toEqual([original]);

    await page.route('**/api/settings/save', (route) => route.fulfill({ status: 503 }), { times: 1 });
    const update = '/db-update source=global name=notes New text';
    await composer.fill(update);
    await run.click();
    await expect(page.getByRole('alert')).toContainText('Could not save settings');
    await expect(composer).toHaveValue(update);
    expect(read()).toEqual(before);
    expect(readFileSync(join(server.userDir, original), 'utf8')).toBe('Original text');

    await run.click();
    await expect(idle).toBeVisible();
    const after = read();
    const replacement: string = after.attachments[0].url;
    expect(after).toMatchObject({ attachments: [{ name: 'notes' }], disabled_attachments: [replacement] });
    expect(readFileSync(join(server.userDir, replacement), 'utf8')).toBe('New text');
    expect(existsSync(join(server.userDir, original))).toBe(false);

    await composer.fill('/data-bank-delete source=global notes');
    await run.click();
    await expect(idle).toBeVisible();
    expect(read()).toMatchObject({ attachments: [], disabled_attachments: [] });
    expect(existsSync(join(server.userDir, replacement))).toBe(false);
});

test('retrying a chat save finishes a disabled Data Bank replacement without uploading again', async ({
    page,
    server,
    mock,
}) => {
    connectToMock(server, mock);
    const dir = join(server.userDir, 'chats', SERAPHINA.chatFolder);
    mkdirSync(dir, { recursive: true });
    const url = 'user/files/notes.txt';
    mkdirSync(join(server.userDir, 'user/files'), { recursive: true });
    writeFileSync(join(server.userDir, url), 'Original text');
    const header = { chat_metadata: { integrity: 'notes', attachments: [{ name: 'notes', url, size: 13 }] } };
    writeFileSync(
        join(dir, 'Notes.jsonl'),
        JSON.stringify(header) + '\n' + JSON.stringify({ name: 'Seraphina', mes: 'Hello.' }),
    );
    server.changeSettings(({ extension_settings }) => {
        extension_settings.disabled_attachments = [url];
    });
    const settings = () => JSON.parse(readFileSync(join(server.userDir, 'settings.json'), 'utf8'));
    const chat = () => readChats(server, SERAPHINA.chatFolder)[0].header;
    await page.goto('/next#chat?file=Notes&avatar=default_Seraphina.png');
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    await composer.fill('/db-update url=' + url + ' New text');
    await page.route('**/api/chats/save', (route) => route.fulfill({ status: 503 }), { times: 1 });
    const upload = page.waitForResponse('**/api/files/upload');
    await page.getByRole('button', { name: 'Run command' }).click();
    const { path } = await (await upload).json();
    await expect(page.getByRole('alert')).toContainText('Could not save');
    expect(chat()).toMatchObject(header);
    expect(readFileSync(join(server.userDir, url), 'utf8')).toBe('Original text');
    expect(settings().extension_settings.disabled_attachments).toEqual([url, path]);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const saved = page.waitForResponse('**/api/settings/save');
    await page.getByLabel('Enter to send').selectOption('-1');
    expect((await saved).ok()).toBe(true);
    await page.keyboard.press('Escape');
    await composer.fill('Draft');
    await page.getByRole('button', { name: 'Retry save' }).click();
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
    expect(chat()).toMatchObject({ chat_metadata: { attachments: [{ url: path, name: 'notes' }] } });
    expect(readFileSync(join(server.userDir, path), 'utf8')).toBe('New text');
    expect(settings()).toMatchObject({
        extension_settings: { disabled_attachments: [path] },
        power_user: { send_on_enter: -1 },
    });
    expect(existsSync(join(server.userDir, url))).toBe(false);
});

test('changing a vector threshold preserves the omitted model and unknown fields', async ({ page, server, mock }) => {
    connectToMock(server, mock);
    const original = { source: 'openrouter', server_url: '', future_field: { keep: true } };
    server.changeSettings(({ extension_settings }) => {
        extension_settings.vectors = original;
    });
    await page.goto('/next#chat?file=Temporary+chat&avatar=');
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill('/vector-threshold 0.6');
    await page.getByRole('button', { name: 'Run command' }).click();
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeVisible();
    const settings = JSON.parse(readFileSync(join(server.userDir, 'settings.json'), 'utf8'));
    expect(settings.extension_settings.vectors).toEqual({ ...original, score_threshold: 0.6 });
});
