import type { Locator, Page } from '@playwright/test';
import { expect } from '../util/e2e-fixtures.ts';
import { prepareGoldenPage } from './golden-utils.ts';

async function openHome(page: Page, preset?: string) {
    await prepareGoldenPage(page);
    await page.goto(preset ? '/#connections' : '/');
    if (!preset) return;

    const ai = page.getByRole('dialog', { name: 'AI' });
    await ai.getByRole('button', { name: /^Writing preset / }).click();
    await ai.getByRole('combobox', { name: 'Writing preset' }).selectOption({ label: preset });
    await ai.getByRole('button', { name: 'Apply preset' }).click();
    await expect(page.getByText('Preset applied.', { exact: true })).toBeVisible();
    await ai.getByRole('button', { name: 'Close', exact: true }).click();
}

export async function openChat(page: Page, title: string, preset?: string) {
    await openHome(page, preset);
    await page.getByRole('link', { name: title }).click();
}

export async function openNewChat(page: Page, name: string, preset?: string) {
    await openHome(page, preset);
    await page.getByRole('button', { name: 'Choose a character' }).click();
    await page.getByRole('button', { name, exact: true }).click();
    await expect(page).toHaveURL(/#chat\?/);
    const original = page.url();
    await page.getByRole('button', { name: 'Chats', exact: true }).click();
    await page.getByRole('button', { name: 'New chat with ' + name }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page).not.toHaveURL(original);
    await expect(page.getByRole('article').first()).toBeVisible();
}

export async function sendMessage(page: Page, text: string) {
    await page.getByRole('textbox', { name: 'Message' }).fill(text);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
}

export async function chooseReplyAction(page: Page, name: 'Regenerate' | 'Continue' | 'Impersonate') {
    await page.getByRole('button', { name: 'Reply actions' }).click();
    await page.getByRole('menuitem', { name, exact: true }).click();
}

export async function chooseMessageAction(row: Locator, name: 'Hide from prompt' | 'Delete message') {
    // The golden user keeps message actions expanded.
    await row.getByRole('button', { name, exact: true }).click();
}

export async function editMessage(row: Locator, text: string) {
    await row.getByRole('button', { name: 'Edit message' }).click();
    const dialog = row.page().getByRole('dialog', { name: 'Edit message' });
    await dialog.getByRole('textbox', { name: 'Message', exact: true }).fill(text);
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    // Editing prepares the message asynchronously before the save disables reply actions.
    await expect(dialog).toBeHidden();
}

export const scriptChat = 'Vela - 2025-07-01@09h00m00s';

export async function executeScript(page: Page, script: string) {
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    await composer.fill(script);
    await page.getByRole('button', { name: 'Run command', exact: true }).click();
}

export async function waitForReply(page: Page) {
    await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeHidden();
}
