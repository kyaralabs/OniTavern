import fs from 'node:fs';
import path from 'node:path';
import { test, expect, openApp } from '../util/e2e-fixtures.js';

/**
 * A sprite whose folder or file name holds `#` or `%` is shown, and deleted, under its name: the address of the
 * picture escapes them, and the gallery reads the name of the file back from it.
 */

const PICTURE = fs.readFileSync(
    path.join(import.meta.dirname, '..', 'fixtures', 'golden-data', 'default-user', 'characters', 'Mira', 'joy.png'),
);

test('a sprite named with # and % is shown and deleted', async ({ page, server }) => {
    const folder = path.join(server.userDir, 'characters', 'Seraphina', 'Set #2 50%');
    const sprite = path.join(folder, 'joy-#3 100%.png');
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(sprite, PICTURE);
    server.changeSettings((settings) => {
        settings.power_user.auto_connect = false;
        settings.extension_settings.memory.promptInterval = 0;
        // Matched on the name of the avatar file, without its extension.
        settings.extension_settings.expressionOverrides = [{ name: 'default_Seraphina', path: 'Seraphina/Set #2 50%' }];
    });

    await openApp(page);
    await page.evaluate(async () => {
        const { characters, selectCharacterById } = await import('/script.js');
        await selectCharacterById(characters.findIndex((character) => character.name === 'Seraphina'));
    });

    const item = page.locator('.expression_list_item[data-expression="joy"][data-expression-type="success"]');
    await expect(item).toHaveAttribute('data-filename', 'joy-#3 100%.png');
    await expect(item.locator('.expression_list_image_container')).toHaveAttribute('title', 'joy-#3 100%');
    const image = item.locator('img.expression_list_image');
    await expect
        .poll(() => image.evaluate((img) => /** @type {HTMLImageElement} */ (img).naturalWidth))
        .toBeGreaterThan(0);

    await item.locator('.expression_list_delete').dispatchEvent('click');
    await page.locator('.popup-button-ok').click();
    await expect.poll(() => fs.existsSync(sprite)).toBe(false);
});
