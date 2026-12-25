import { expect, test } from '../util/e2e-fixtures.ts';

test('background folders share images, keep a chosen cover and preserve mixed assignments', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/next#settings');
    const open = page.getByRole('button', { name: 'Background', exact: true });
    const gallery = page.getByRole('dialog', { name: 'Background', exact: true });
    const folders = gallery.getByRole('group', { name: 'Background folders' });
    const button = (name: string) => gallery.getByRole('button', { name, exact: true });
    const checkbox = (name: string) => folders.getByRole('checkbox', { name, exact: true });
    const clean = button('Select bedroom clean.jpg');
    const red = button('Select bedroom red.jpg');
    const all = folders.getByRole('button', { name: 'All', exact: true });

    await open.click();
    await expect(folders).toBeHidden();
    await button('Manage').click();
    for (const name of [' Rooms ', 'Scenes']) {
        page.once('dialog', (dialog) => dialog.accept(name));
        await button('New folder').click();
        await expect(button(name.trim())).toBeVisible();
    }

    await clean.click();
    await red.click();
    await checkbox('Rooms').check();
    await checkbox('Scenes').check();
    await button('Apply folders').click();
    await expect(button('Rooms').locator('img')).toHaveAttribute('src', '/thumbnail?type=bg&file=bedroom%20clean.jpg');
    await button('Rooms').click();
    await expect(button('Select _black.jpg')).toHaveCount(0);
    await red.click();
    await button('Set as folder cover').click();
    await expect(button('Rooms').locator('img')).toHaveAttribute('src', '/thumbnail?type=bg&file=bedroom%20red.jpg');
    page.once('dialog', (dialog) => dialog.accept('Interiors'));
    await button('Rename folder').click();
    await expect(button('Interiors')).toHaveAttribute('aria-pressed', 'true');

    await page.reload();
    await open.click();
    await expect(button('Interiors').locator('img')).toHaveAttribute(
        'src',
        '/thumbnail?type=bg&file=bedroom%20red.jpg',
    );
    await button('Interiors').click();
    await button('Manage').click();
    await red.click();
    await checkbox('Scenes').uncheck();
    await button('Apply folders').click();
    await all.click();

    await clean.click();
    await red.click();
    await expect(checkbox('Scenes')).toBeChecked({ indeterminate: true });
    await checkbox('Interiors').uncheck();
    await button('Apply folders').click();
    await button('Interiors').click();
    await expect(clean).toHaveCount(0);
    await expect(red).toHaveCount(0);
    await button('Scenes').click();
    await expect(clean).toBeVisible();
    await expect(red).toHaveCount(0);

    page.once('dialog', (dialog) => dialog.dismiss());
    await button('Delete folder').click();
    await expect(button('Scenes')).toHaveAttribute('aria-pressed', 'true');
    page.once('dialog', (dialog) => dialog.accept());
    await button('Delete folder').click();
    await expect(button('Scenes')).toHaveCount(0);
    await expect(all).toHaveAttribute('aria-pressed', 'true');
    await expect(clean).toBeVisible();
    await expect(red).toBeVisible();
});

test('a folder created before an assignment fails is available for retry', async ({ page }) => {
    await page.goto('/next#settings');
    await page.getByRole('button', { name: 'Background', exact: true }).click();
    const gallery = page.getByRole('dialog', { name: 'Background', exact: true });
    const button = (name: string) => gallery.getByRole('button', { name, exact: true });
    await button('Manage').click();
    await button('Select bedroom clean.jpg').click();
    await page.route('**/api/image-metadata/folders/assign', (route) => route.fulfill({ status: 503 }), { times: 1 });
    page.once('dialog', (dialog) => dialog.accept('Town'));
    await button('New folder').click();
    await expect(gallery.getByText(/Created “Town”/)).toBeVisible();
    await page.reload();
    await page.getByRole('button', { name: 'Background', exact: true }).click();
    await button('Manage').click();
    await button('Select bedroom clean.jpg').click();
    await gallery.getByRole('checkbox', { name: 'Town' }).check();
    await button('Apply folders').click();
    await button('Town').click();
    await expect(button('Select bedroom clean.jpg')).toBeVisible();
    await expect(button('Select _black.jpg')).toHaveCount(0);
});
