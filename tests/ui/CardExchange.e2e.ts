import fs from 'node:fs';
import path from 'node:path';
import { read as readCard } from '../../src/character-card-parser.ts';
import type { TavernCardV2 } from '../../src/types/spec-v2.ts';
import { test, expect } from '../util/e2e-fixtures.ts';
import { REPO_ROOT } from '../util/test-server.ts';

test('a phone can import a card with tags and export its embedded lore without private chat details', async ({
    page,
    server,
}) => {
    const file = path.join(REPO_ROOT, 'tests/fixtures/journeys/Marlow.json');
    const original: TavernCardV2 = JSON.parse(fs.readFileSync(file, 'utf8'));
    server.changeSettings((settings) => {
        settings.power_user.tag_import_setting = 1;
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/next#characters');
    await page.getByRole('button', { name: 'Import characters' }).click();
    const dialog = page.getByRole('dialog', { name: 'Import characters' });
    await dialog.getByLabel('Card files').setInputFiles(file);
    await dialog.getByRole('button', { name: 'Import', exact: true }).click();
    await dialog.getByRole('button', { name: 'Add tags' }).click();
    await dialog.getByRole('button', { name: 'Done' }).click();

    await page.reload();
    const tags = page.getByRole('button', { name: 'Edit tags for Marlow' });
    await expect(tags).toContainText('lighthouse');
    await expect(tags).toContainText('sea spray');
    const favourite = page.getByRole('button', { name: 'Favourite Marlow' });
    await favourite.click();
    await expect(favourite).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'Edit Marlow', exact: true }).click();
    await page.getByText('File actions', { exact: true }).click();
    for (const format of ['JSON', 'PNG']) {
        const download = page.waitForEvent('download');
        await page.getByRole('button', { name: 'Export ' + format }).click();
        const exported = await download;
        expect(exported.suggestedFilename()).toBe('Marlow.' + format.toLowerCase());
        const bytes = fs.readFileSync(await exported.path());
        const card = JSON.parse(format === 'PNG' ? readCard(bytes) : bytes.toString('utf8'));
        expect(card).not.toHaveProperty('chat');
        expect(card.fav).toBe(false);
        expect(card.data).toEqual(original.data);
    }
});

test('a mixed batch of links and IDs imports the character and explains why it skipped a lorebook', async ({
    page,
    server,
}) => {
    server.changeSettings((settings) => {
        settings.power_user.tag_import_setting = 2;
    });
    await page.route('**/api/content/importurl', (route) =>
        route.fulfill({
            headers: {
                'X-Custom-Content-Type': 'lorebook',
                'Content-Disposition': 'attachment; filename="Ocean.json"',
            },
            json: { name: 'Ocean', entries: {} },
        }),
    );
    await page.route('**/api/content/importuuid', (route) =>
        route.fulfill({
            headers: { 'X-Custom-Content-Type': 'character', 'Content-Disposition': 'attachment; filename="Mira.png"' },
            path: path.join(REPO_ROOT, 'tests/fixtures/golden-data/default-user/characters/Mira.png'),
        }),
    );
    await page.goto('/next#characters');
    await page.getByRole('button', { name: 'Import characters' }).click();
    const dialog = page.getByRole('dialog', { name: 'Import characters' });
    await dialog.getByLabel('Links or IDs').fill('https://cards.example/ocean\nartist/mira');
    await dialog.getByRole('button', { name: 'Import', exact: true }).click();
    await expect(dialog).toContainText(/lorebook/i);
    await dialog.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByRole('button', { name: 'Mira', exact: true })).toBeVisible();
    expect(fs.existsSync(path.join(server.userDir, 'characters', 'Ocean.png'))).toBe(false);
});
