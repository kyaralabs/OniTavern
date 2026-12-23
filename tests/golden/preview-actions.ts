import type { Page } from '@playwright/test';
import { prepareGoldenPage } from './golden-utils.ts';

export async function openPreviewChat(page: Page, title: string) {
    await prepareGoldenPage(page);
    await page.goto('/next');
    await page.getByRole('link', { name: title }).click();
}

export async function sendPreviewMessage(page: Page, text: string) {
    await page.getByRole('textbox', { name: 'Message' }).fill(text);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
}
