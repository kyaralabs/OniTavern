import { test, expect, openApp } from '../util/e2e-fixtures.js';

test('the Data Bank imports a local file and a web page', async ({ page }) => {
    await openApp(page);
    await page.locator('#manageAttachments').dispatchEvent('click');
    const add = page.locator('.globalAttachmentsTitle .openActionModalButton');
    const sources = page.locator('.actionButtonsModal .actionButtonText');
    const list = page.locator('.globalAttachmentsList .attachmentListItem');

    await add.click();
    const chooser = page.waitForEvent('filechooser');
    await sources.getByText('File', { exact: true }).click();
    await (await chooser).setFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Local notes') });
    await expect(list).toContainText(['notes.txt']);
    const url = await list.getAttribute('data-attachment-url');
    expect(await (await page.request.get(String(url))).text()).toBe('Local notes');

    await page.route('**/api/search/visit', (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: '<html><head><title>Harbour</title></head><body><p>The tide is in.</p></body></html>',
        }),
    );
    await add.click();
    await sources.getByText('Web', { exact: true }).click();
    await page.locator('.popup-input:visible').fill('https://example.com/harbour');
    await page.getByText('Scrape', { exact: true }).click();
    await expect(list).toHaveCount(2);
    await list.filter({ hasText: 'Harbour' }).locator('.viewAttachmentButton').click();
    await expect(page.locator('.file_modal code')).toContainText('The tide is in.');
});
