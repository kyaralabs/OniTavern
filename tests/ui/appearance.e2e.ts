import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '../util/e2e-fixtures.ts';

test('a theme updates both pages without losing custom CSS preferences or unrelated fields', async ({
    page,
    server,
}) => {
    const css = '#chat { --sky: evening }';
    const original = { name: 'Evening', font_scale: 1.15, custom_css: css, future: { keep: true } };
    const file = join(server.userDir, 'themes', 'Evening.json');
    writeFileSync(file, JSON.stringify(original));
    server.changeSettings(({ power_user }) => {
        Object.assign(power_user, { custom_css_enabled: false, chat_width: 63, future: ['unchanged'] });
    });
    await page.goto('/next#settings');
    const theme = page.getByRole('combobox', { name: 'Theme', exact: true });
    await theme.selectOption('Evening');
    const root = page.locator('html');
    await expect(root).toHaveCSS('--fontScale', '1.15');
    await expect(root).toHaveCSS('--sheldWidth', '63vw');
    await expect(page.locator('#custom-style')).toHaveCount(0);
    await page.getByRole('slider', { name: 'Text size' }).fill('120');
    await expect(root).toHaveCSS('--fontScale', '1.2');
    await page.getByText('Theme colors', { exact: true }).click();
    const text = page.getByLabel('Text color', { exact: true });
    await text.fill('#abcdef');
    await text.blur();
    await expect(root).toHaveCSS('--SmartThemeBodyColor', 'rgba(171, 205, 239, 1)');
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(original);

    await page.getByRole('button', { name: 'Manage themes' }).click();
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'Update theme' }).click();
    await expect
        .poll(() => JSON.parse(readFileSync(file, 'utf8')))
        .toMatchObject({ ...original, font_scale: 1.2, main_text_color: 'rgba(171, 205, 239, 1)' });
    expect(JSON.parse(readFileSync(join(server.userDir, 'settings.json'), 'utf8'))).toMatchObject({
        power_user: { theme: 'Evening', custom_css_enabled: false, custom_css: css, future: ['unchanged'] },
    });
    await page.reload();
    await expect(theme).toHaveValue('Evening');
    await page.getByText('Custom CSS', { exact: true }).click();
    await page.getByLabel('Enable custom CSS').check();
    await expect(page.locator('#chat')).toHaveCSS('--sky', 'evening');
});

test('a name collision and a failed switch leave the original theme files intact', async ({ page, server }) => {
    const file = join(server.userDir, 'themes', 'Evening.json');
    const original = JSON.stringify({ name: 'Sunset' });
    writeFileSync(file, original);
    await page.goto('/next#settings');
    const theme = page.getByRole('combobox', { name: 'Theme', exact: true });
    const current = await theme.inputValue();
    const selected = join(server.userDir, 'themes', current + '.json');
    const before = readFileSync(selected, 'utf8');
    await page.getByRole('button', { name: 'Manage themes' }).click();
    page.once('dialog', (dialog) => dialog.accept('Evening'));
    await page.getByRole('button', { name: 'Save as new' }).click();
    await expect(page.getByText(/already has that name/)).toBeVisible();
    expect(readFileSync(file, 'utf8')).toBe(original);

    await page.route('**/api/settings/save', (route) => route.fulfill({ status: 503 }), { times: 1 });
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'Delete theme' }).click();
    await expect(page.getByText(/Could not apply the theme/)).toBeVisible();
    await expect(theme).toHaveValue(current);
    expect(readFileSync(selected, 'utf8')).toBe(before);
});

test('custom CSS survives a failed save and can be skipped for one visit', async ({ page, server }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/next#settings');
    await page.getByText('Custom CSS', { exact: true }).click();
    const box = page.getByRole('textbox', { name: 'Custom CSS' });
    const css = '#chat { --sky: sunset }';
    await box.fill(css);
    const save = page.getByRole('button', { name: 'Save CSS' });
    await page.route('**/api/settings/save', (route) => route.fulfill({ status: 503 }), { times: 1 });
    await save.click();
    await expect(page.getByText(/Could not save your appearance/)).toBeVisible();
    await expect(box).toHaveValue(css);
    await save.click();
    await expect(page.locator('#chat')).toHaveCSS('--sky', 'sunset');
    await page.goto('/next?no-css#settings');
    await page.getByText('Custom CSS', { exact: true }).click();
    await expect(box).toHaveValue(css);
    await expect(page.locator('#custom-style')).toHaveCount(0);
    expect(JSON.parse(readFileSync(join(server.userDir, 'settings.json'), 'utf8'))).toMatchObject({
        power_user: { custom_css: css },
    });
});
