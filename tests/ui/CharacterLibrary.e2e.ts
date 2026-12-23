import fs from 'node:fs';
import path from 'node:path';
import { readChats } from '../journeys/journey-utils.ts';
import { test, expect } from '../util/e2e-fixtures.ts';

test('a phone can start and resume a legacy character’s chat and keep its favourite', async ({ page, server }) => {
    const card = new URL('../fixtures/golden-data/default-user/characters/Old Tom.png', import.meta.url);
    fs.copyFileSync(card, path.join(server.userDir, 'characters', 'Old Tom.png'));
    await page.setViewportSize({ width: 390, height: 844 });
    const choose = page.getByRole('button', { name: 'Choose a character' });
    const library = page.getByRole('dialog', { name: 'Characters' });
    const tom = library.getByRole('button', { name: 'Old Tom', exact: true });
    const seraphina = library.getByRole('button', { name: 'Seraphina', exact: true });
    const favourite = library.getByRole('button', { name: 'Favourite Old Tom' });

    await page.goto('/next');
    await choose.click();
    await expect(seraphina).toBeVisible();
    await library.getByRole('searchbox', { name: 'Search characters' }).fill('tom');
    await expect(seraphina).toHaveCount(0);
    await tom.click();
    await expect(page.getByRole('article')).toContainText('Mind the nets');
    const chats = readChats(server, 'Old Tom');
    expect(chats).toHaveLength(1);

    // Updating the chat pointer must leave the V1 card readable for subsequent edits.
    await page.getByRole('button', { name: 'Characters', exact: true }).click();
    await favourite.click();
    await expect(favourite).toHaveAttribute('aria-pressed', 'true');

    await page.goto('/next');
    await choose.click();
    await expect(seraphina).toBeVisible();
    await library.getByRole('button', { name: 'Favourites' }).click();
    await expect(seraphina).toHaveCount(0);
    await tom.click();
    await expect(page.getByRole('article')).toContainText('Mind the nets');
    expect(readChats(server, 'Old Tom')).toEqual(chats);
});
