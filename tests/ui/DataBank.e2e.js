import { test, expect, openApp } from '../util/e2e-fixtures.ts';

/** @param {import('@playwright/test').Page} page @param {string} command */
function run(page, command) {
    return page.evaluate(async (command) => {
        const { executeSlashCommandsWithOptions } = await import('/scripts/slash-commands.js');
        return (await executeSlashCommandsWithOptions(command)).pipe;
    }, command);
}

test('the Data Bank keeps valid imports and skips failed files and pages', async ({ page }) => {
    await openApp(page);
    await page.locator('#manageAttachments').dispatchEvent('click');
    const add = page.locator('.globalAttachmentsTitle .openActionModalButton');
    const sources = page.locator('.actionButtonsModal .actionButtonText');
    const list = page.locator('.globalAttachmentsList .attachmentListItem');

    await add.click();
    const chooser = page.waitForEvent('filechooser');
    await sources.getByText('File', { exact: true }).click();
    const picker = await chooser;
    await picker.setFiles([
        { name: 'broken.pdf', mimeType: 'application/pdf', buffer: Buffer.from('invalid PDF') },
        { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Local notes') },
    ]);
    await expect(page.locator('.toast-error')).toContainText('Could not convert file');
    await expect(page.locator('.toast-success')).toContainText('Imported one file.');
    await expect(list).toContainText(['notes.txt']);
    const url = await list.getAttribute('data-attachment-url');
    expect(await (await page.request.get(String(url))).text()).toBe('Local notes');

    await page.route('**/api/search/visit', (route) => {
        if (route.request().postDataJSON().url === 'https://missing.test/') {
            return route.fulfill({ status: 500, body: 'Internal Server Error' });
        }
        return route.fulfill({
            contentType: 'text/html',
            body: '<html><head><title>Harbour</title></head><body><p>The tide is in.</p></body></html>',
        });
    });
    await add.click();
    await sources.getByText('Web', { exact: true }).click();
    await page.locator('.popup-input:visible').fill('https://missing.test/\nhttps://example.com/harbour');
    await page.getByText('Scrape', { exact: true }).click();
    await expect(page.locator('.toast-error').filter({ hasText: 'missing.test' })).toBeVisible();
    await expect(list).toHaveCount(2);
    await list.filter({ hasText: 'Harbour' }).locator('.viewAttachmentButton').click();
    await expect(page.locator('.file_modal code')).toContainText('The tide is in.');
});

test('a failed Data Bank update keeps the original file until a retry succeeds', async ({ page }) => {
    await openApp(page);
    await page.clock.setFixedTime(new Date('2026-01-01T00:00:00Z'));
    const original = await run(page, '/db-add source=global name=notes Original text');
    await run(page, '/db-disable source=global notes');
    await page.route('**/api/files/upload', (route) => route.fulfill({ status: 500 }), { times: 1 });
    await run(page, '/db-update source=global name=notes New text');
    await expect(page.locator('.toast-error')).toContainText('Could not upload file');
    expect(await run(page, '/db-get source=global notes')).toBe('Original text');

    const updated = await run(page, '/db-update source=global name=notes New text');
    expect(updated).not.toBe(original);
    expect(
        await page.evaluate(async () => {
            const { getDataBankAttachments } = await import('/scripts/chats.js');
            return getDataBankAttachments().map((file) => file.url);
        }),
    ).not.toContain(updated);
    expect(await run(page, '/db-get source=global notes')).toBe('New text');
    expect((await page.request.get(String(original))).status()).toBe(404);
});

test('a chat switch during an update leaves both Data Banks intact', async ({ page }) => {
    await openApp(page);
    const original = await run(page, '/db-add source=chat name=notes Original text');
    await page.route(
        '**/api/files/upload',
        async (route) => {
            await page.evaluate(async () => {
                const { characters, selectCharacterById } = await import('/script.js');
                await selectCharacterById(characters.findIndex((character) => character.name === 'Seraphina'));
            });
            await route.continue();
        },
        { times: 1 },
    );
    await run(page, '/db-update source=chat name=notes New text');
    expect(await run(page, '/db-list source=chat')).toBe('[]');
    expect(await (await page.request.get(String(original))).text()).toBe('Original text');
});
