import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { connectToMock, holdStream, readChats, replyInTurn, SERAPHINA } from '../journeys/journey-utils.ts';
import { expect, test, type WorkerServer } from '../util/e2e-fixtures.ts';

async function open(page: Page, server: WorkerServer, replies = 1) {
    const dir = join(server.userDir, 'chats', SERAPHINA.chatFolder);
    mkdirSync(dir, { recursive: true });
    const rows = [
        { chat_metadata: { integrity: 'keys', lastInContextMessageId: 1 } },
        { name: 'Ivy', is_user: true, mes: 'Where next?' },
        ...Array.from({ length: replies }, (_, i) => ({ name: 'Seraphina', mes: 'Day ' + (i + 1) })),
    ];
    writeFileSync(join(dir, 'Keys.jsonl'), rows.map((row) => JSON.stringify(row)).join('\n'));
    await page.goto('/next#chat?file=Keys&avatar=default_Seraphina.png');
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    await expect(composer).toBeVisible();
    return composer;
}

test('Markdown and edit keys preserve a draft and can reach a user message above the loaded page', async ({
    page,
    server,
    mock,
}) => {
    connectToMock(server, mock);
    server.changeSettings(({ power_user }) => {
        power_user.send_on_enter = -1;
        power_user.enable_md_hotkeys = true;
    });
    const composer = await open(page, server, 40);
    await composer.fill('Draft');
    await composer.selectText();
    await composer.press('Control+b');
    await expect(composer).toHaveValue('**Draft**');
    await composer.press('Control+b');
    await composer.press('End');
    await composer.press('Enter');
    await composer.press('ArrowUp');
    await expect(composer).toHaveValue('Draft\n');
    await composer.clear();
    const editor = page.getByRole('dialog', { name: 'Edit message' });
    const text = editor.getByRole('textbox', { name: 'Message', exact: true });
    await composer.press('Control+ArrowUp');
    await expect(text).toHaveValue('Where next?');
    await text.press('Escape');
    await expect(editor).toBeHidden();
    await composer.press('ArrowUp');
    await expect(text).toHaveValue('Day 40');
    await text.fill('Updated');
    await text.press('Control+Enter');
    await expect(editor).toBeHidden();
    await expect.poll(() => readChats(server, SERAPHINA.chatFolder)[0].messages.at(-1)?.mes).toBe('Updated');
    await composer.press('Control+Shift+ArrowUp');
    await expect(page.getByText('Day 1', { exact: true })).toBeInViewport();
    await composer.press('Control+Shift+ArrowDown');
    await expect(page.getByText('Updated', { exact: true })).toBeInViewport();
    expect(mock.generations).toHaveLength(0);
});

test('reply shortcuts distinguish drafts, swipes and regeneration, and Escape stops a stream', async ({
    page,
    server,
    mock,
}) => {
    connectToMock(server, mock, { stream: true });
    const composer = await open(page, server);
    const reply = page.getByRole('article').last();
    async function saved(text: string) {
        await expect(reply).toContainText(text);
        await expect(reply.getByRole('button', { name: 'Edit message' })).toBeEnabled();
    }
    replyInTurn(mock, ['East.', 'West.', 'North.']);
    await composer.fill('Go on. [Map](/)');
    await composer.press('Control+Enter');
    await saved('East.');
    await expect(page.getByRole('article').nth(2)).toContainText('Go on.');
    await composer.press('ArrowRight');
    await saved('West.');
    await composer.press('ArrowLeft');
    await saved('East.');
    page.once('dialog', (dialog) => dialog.accept());
    await composer.press('Control+Enter');
    await saved('North.');
    const { opened, closedEarly } = holdStream(mock);
    await composer.press('Alt+Enter');
    (await opened).send('Past the gate.');
    await expect(reply).toContainText('Past the gate.');
    await page.getByRole('link', { name: 'Map', exact: true }).press('Escape');
    expect(await closedEarly).toBe(true);
    await saved('North.');
    expect(mock.generations).toHaveLength(4);
});
