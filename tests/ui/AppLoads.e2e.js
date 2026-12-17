import { test, expect, openApp } from '../util/e2e-fixtures.js';

test('the app loads', async ({ page }) => {
    await openApp(page);
    await expect(page).toHaveTitle('SillyTavern');
});
