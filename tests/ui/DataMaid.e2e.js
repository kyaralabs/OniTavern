import fs from 'node:fs';
import path from 'node:path';
import { expect, openApp, test } from '../util/e2e-fixtures.js';
import { ApiClient } from '../util/test-server.js';

test('Data Maid keeps the list when another scan invalidates Delete All', async ({ server, page }) => {
    const file = path.join(server.userDir, 'user/files/note.txt');
    fs.writeFileSync(file, 'A loose note');
    await openApp(page);
    await page.locator('#data_maid_button').dispatchEvent('click');
    const scan = page.locator('.dataMaidStartButton');
    const category = page.locator('.dataMaidCategory').filter({ hasText: 'note.txt' });

    async function deleteAll() {
        await expect(category).toBeVisible();
        await category.locator('.dataMaidDeleteAll').click();
        const response = page.waitForResponse((r) => r.url().endsWith('/api/data-maid/delete'));
        await page
            .locator('dialog.popup[open]')
            .filter({ hasText: 'Are you sure?' })
            .locator('.popup-button-ok')
            .click();
        return (await response).status();
    }

    await scan.click();
    await expect(category).toBeVisible();
    // A second tab replaces the token of the open report.
    const api = await new ApiClient(server.url).init();
    await api.postJson('/api/data-maid/report');
    expect(await deleteAll()).toBe(403);
    await expect(page.locator('#toast-container .toast-error')).toContainText('Scan again');
    await expect(category).toBeVisible();
    expect(fs.readFileSync(file, 'utf8')).toBe('A loose note');

    await scan.click();
    expect(await deleteAll()).toBe(204);
    await expect(category).toHaveCount(0);
    expect(fs.existsSync(file)).toBe(false);
});
