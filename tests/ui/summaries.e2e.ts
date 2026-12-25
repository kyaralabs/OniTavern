import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { connectToMock, readChats, replyInTurn, SERAPHINA } from '../journeys/journey-utils.ts';
import { expect, test, type WorkerServer } from '../util/e2e-fixtures.ts';
import { sendPreviewMessage } from '../golden/preview-actions.ts';

async function open(page: Page, server: WorkerServer, count: number) {
    const dir = join(server.userDir, 'chats', SERAPHINA.chatFolder);
    mkdirSync(dir, { recursive: true });
    const rows = Array.from({ length: count }, (_, i) => ({
        name: 'Seraphina',
        mes: 'Day ' + i,
        extra: { custom: i, memory: i === 0 ? 'Arrived at the inn.' : undefined },
    }));
    const header = { chat_metadata: { integrity: 'journey' } };
    writeFileSync(join(dir, 'Journey.jsonl'), [header, ...rows].map((row) => JSON.stringify(row)).join('\n'));
    await page.goto('/next#chat?file=Journey&avatar=default_Seraphina.png');
    await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
    return () => readChats(server, SERAPHINA.chatFolder)[0].messages;
}

async function editor(page: Page) {
    await page.getByRole('button', { name: 'Chat options' }).click();
    await page.getByRole('button', { name: 'Summary', exact: true }).click();
    return page.getByRole('dialog', { name: 'Summary' });
}

test('a summary patch can be retried without another generation and restored after reloading', async ({
    page,
    server,
    mock,
}) => {
    await page.setViewportSize({ width: 390, height: 844 });
    connectToMock(server, mock);
    const rows = await open(page, server, 33);
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    await composer.fill('Draft for later');
    const dialog = await editor(page);
    const summary = dialog.getByLabel('Current summary');
    await expect(summary).toHaveValue('Arrived at the inn.');
    // A failed patch falls back to a full save. Simulate an outage for both requests.
    await page.route('**/api/chats/{patch,save}', (route) => route.fulfill({ status: 503 }), { times: 2 });
    replyInTurn(mock, ['We crossed the moors.']);
    await dialog.getByRole('button', { name: 'Summarize now' }).click();
    await expect(dialog.getByRole('alert')).toContainText('Could not save');
    await expect(summary).toHaveValue('We crossed the moors.');
    await summary.fill('Crossed the moors on foot.');
    await dialog.getByLabel('Pause automatic updates').check();
    await dialog.getByRole('button', { name: 'Retry save' }).click();
    await expect(dialog).toBeHidden();
    expect(mock.generations).toHaveLength(1);
    expect(rows()[31].extra).toEqual({ custom: 31, memory: 'Crossed the moors on foot.' });
    await expect(composer).toHaveValue('Draft for later');
    const settings: unknown = JSON.parse(readFileSync(join(server.userDir, 'settings.json'), 'utf8'));
    expect(settings).toMatchObject({ extension_settings: { memory: { memoryFrozen: true, promptInterval: 0 } } });
    await composer.clear();
    await page.reload();
    await editor(page);
    await expect(summary).toHaveValue('Crossed the moors on foot.');
    page.once('dialog', (dialog) => dialog.accept());
    await dialog.getByRole('button', { name: 'Restore previous' }).click();
    await expect(summary).toHaveValue('Arrived at the inn.');
    expect(rows()[31].extra).toEqual({ custom: 31 });
});

test('a summary saved on a lone greeting reopens in the editor and stays out of the next prompt', async ({
    page,
    server,
    mock,
}) => {
    await page.setViewportSize({ width: 390, height: 844 });
    connectToMock(server, mock);
    const rows = await open(page, server, 1);
    const dialog = await editor(page);
    const summary = dialog.getByLabel('Current summary');
    await summary.fill('Meet at the bridge.');
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(dialog).toBeHidden();
    await page.reload();
    await editor(page);
    await expect(summary).toHaveValue('Meet at the bridge.');
    await expect(dialog.getByText(/saved on the only message/)).toBeVisible();
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    replyInTurn(mock, ['A quiet morning.']);
    await sendPreviewMessage(page, 'Good morning.');
    await expect.poll(() => rows().at(-1)?.mes).toBe('A quiet morning.');
    expect(JSON.stringify(mock.generations[0].body)).not.toContain('Meet at the bridge.');
});

test('a background summary attaches to the messages it read while the conversation continues', async ({
    page,
    server,
    mock,
}) => {
    connectToMock(server, mock);
    server.changeSettings((s) => Object.assign(s.extension_settings.memory, { prompt_builder: 2, promptInterval: 3 }));
    const rows = await open(page, server, 2);
    // The automatic check must wait for the assistant reply to reach disk, even on retry.
    let saves = 0;
    await page.route('**/api/chats/save', (route) =>
        ++saves === 2 ? route.fulfill({ status: 503 }) : route.continue(),
    );
    const hold = Promise.withResolvers<void>();
    let requests = 0;
    await page.route('**/api/backends/chat-completions/generate', async (route) => {
        if (++requests !== 2) return route.continue();
        const response = await route.fetch();
        await hold.promise;
        await route.fulfill({ response });
    });
    replyInTurn(mock, ['We ride at dawn.', 'The road leads north.', 'At first light.']);
    try {
        await sendPreviewMessage(page, 'Which road?');
        await page.getByRole('button', { name: 'Retry save' }).click();
        await expect.poll(() => mock.generations.length).toBe(2);
        await sendPreviewMessage(page, 'When?');
        await expect.poll(() => rows().at(-1)?.mes).toBe('At first light.');
    } finally {
        hold.resolve();
    }
    await expect.poll(() => rows()[2].extra).toMatchObject({ memory: 'The road leads north.' });
    expect(rows()[4].extra).not.toHaveProperty('memory');
    expect(mock.generations).toHaveLength(3);
});
