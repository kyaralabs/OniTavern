import fs from 'node:fs';
import path from 'node:path';
import { test, expect, openApp } from '../util/e2e-fixtures.ts';

test('/dupe reports a failed copy once and leaves tags alone', async ({ page }) => {
    await openApp(page);
    // A copy that fails on disk returns 200 with an error in the body.
    await page.route('**/api/characters/duplicate', (route) => route.fulfill({ json: { error: true } }));

    const result = await page.evaluate(async () => {
        const { executeSlashCommandsWithOptions } = await import('/scripts/slash-commands.js');
        const { tag_map } = await import('/scripts/tags.js');
        const { pipe } = await executeSlashCommandsWithOptions('/dupe char=Seraphina');
        return { pipe, missingTagKey: Object.hasOwn(tag_map, 'undefined') };
    });

    const notices = page.locator('.toast-error, .toast-success').filter({ hasText: /duplicat/i });
    await expect(notices).toHaveText(['Failed to duplicate character']);
    expect(result).toEqual({ pipe: '', missingTagKey: false });
});

/** @param {import('@playwright/test').Page} page */
async function openBulkMenu(page) {
    await openApp(page);
    await page.locator('#rightNavDrawerIcon').click();
    await page.locator('#bulkEditButton').click();
    await page.locator('#bulkSelectAllButton').click();
    await page.locator('#rm_print_characters_block .character_selected').first().click({ button: 'right' });
}

test('bulk duplication exits selection mode even when the request fails', async ({ page }) => {
    await openBulkMenu(page);
    await page.route('**/api/characters/duplicate', (route) => route.abort());
    await page.locator('#character_context_menu_duplicate').click();

    await expect(page.locator('.toast-error')).toContainText('default_Seraphina.png');
    await expect(page.locator('#character_context_menu')).toBeHidden();
    await expect(page.locator('#bulkEditButton')).not.toHaveClass(/bulk_edit_overlay_active/);
});

test('bulk duplication shows the successful copy when another card has disappeared', async ({ page, server }) => {
    const directory = path.join(server.userDir, 'characters');
    const bram = new URL('../fixtures/golden-data/default-user/characters/Bram.png', import.meta.url);
    fs.copyFileSync(bram, path.join(directory, 'Bram.png'));
    await openBulkMenu(page);
    await expect(page.locator('#bulkSelectedCount')).toHaveText('2');

    fs.unlinkSync(path.join(directory, 'default_Seraphina.png'));
    await page.locator('#character_context_menu_duplicate').click();

    await expect(page.locator('.toast-error')).toContainText('default_Seraphina.png');
    // The context menu is outside the character drawer, so choosing Duplicate closes it.
    await page.locator('#rightNavDrawerIcon').click();
    await expect(page.locator('#rm_print_characters_block .avatar[title$="File: Bram_1.png"]')).toBeVisible();
});
