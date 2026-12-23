import { expect, type Page } from '@playwright/test';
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
