import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { readChats } from '../journeys/journey-utils.ts';
import { expect, type WorkerServer } from '../util/e2e-fixtures.ts';
import { prepareGoldenPage } from './golden-utils.ts';

export async function openPreviewChat(page: Page, title: string) {
    await prepareGoldenPage(page);
    await page.goto('/next');
    await page.getByRole('link', { name: title }).click();
}

export async function openNewPreviewChat(page: Page, name: string) {
    await prepareGoldenPage(page);
    await page.goto('/next');
    await page.getByRole('button', { name: 'Choose a character' }).click();
    await page.getByRole('button', { name, exact: true }).click();
    await page.getByRole('button', { name: 'Chat options' }).click();
    const original = page.url();
    await page.getByRole('button', { name: 'New chat with ' + name }).click();
    await expect(page).not.toHaveURL(original);
    await expect(page.getByRole('article').first()).toBeVisible();
}

export async function sendPreviewMessage(page: Page, text: string) {
    await page.getByRole('textbox', { name: 'Message' }).fill(text);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
}

export async function chooseReplyAction(page: Page, name: 'Regenerate' | 'Continue' | 'Impersonate') {
    await page.getByRole('button', { name: 'Reply actions' }).click();
    await page.getByRole('menuitem', { name, exact: true }).click();
}

// Until the preview has an editor, open the same saved edit as the current page.
export function editVelaReply(server: WorkerServer, text: string) {
    const [{ file, header, messages }] = readChats(server, 'Vela');
    const last = messages.at(-1);
    assert(last?.swipes && last.swipe_id !== undefined);
    last.mes = text;
    last.swipes[last.swipe_id] = text;
    const lines = [header, ...messages].map((row) => JSON.stringify(row));
    fs.writeFileSync(path.join(server.userDir, 'chats', 'Vela', file), lines.join('\n'));
}
