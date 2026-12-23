import fs from 'node:fs';
import path from 'node:path';
import type { TagData } from '../../shared/contracts/settings.ts';
import { readChats } from '../journeys/journey-utils.ts';
import { test, expect } from '../util/e2e-fixtures.ts';

function addOldTom(userDir: string) {
    const card = new URL('../fixtures/golden-data/default-user/characters/Old Tom.png', import.meta.url);
    fs.copyFileSync(card, path.join(userDir, 'characters', 'Old Tom.png'));
}

test('a phone can start and resume a legacy character’s chat and keep its favourite', async ({ page, server }) => {
    addOldTom(server.userDir);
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
    await page.getByRole('button', { name: 'Menu' }).click();
    await page.getByRole('menuitem', { name: 'Characters' }).click();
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

test('a renamed tag keeps its character and filters the library after reload', async ({ page, server }) => {
    addOldTom(server.userDir);
    const groupTag = { id: 'group-tag', name: 'Party', filter_state: 'SELECTED', custom: { keep: true } };
    server.changeSettings((settings) => {
        settings.tags = [groupTag];
        settings.tag_map = { '123': [groupTag.id] };
        settings.extra = { keep: 'unrelated' };
    });
    const saved = (): TagData => JSON.parse(fs.readFileSync(path.join(server.userDir, 'settings.json'), 'utf8'));
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const tom = button('Old Tom');
    const seraphina = button('Seraphina');

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/next');
    await button('Choose a character').click();
    await button('Edit tags for Old Tom').click();
    await page.getByRole('textbox', { name: 'New tag' }).fill('Sailors');
    await button('Add tag').click();
    await button('Save tags').click();
    await expect(page.getByRole('dialog', { name: 'Tags for Old Tom' })).toBeHidden();
    const [id] = saved().tag_map['Old Tom.png'];
    expect(id).toBeTruthy();

    await page.reload();
    await button('Manage tags').click();
    await button('Edit Sailors').click();
    await page.getByRole('textbox', { name: 'Tag name' }).fill('Crew');
    await button('Done').click();
    await button('Save tags').click();
    await expect(page.getByRole('dialog', { name: 'Manage tags' })).toBeHidden();
    await page.reload();
    await expect(seraphina).toBeVisible();
    await button('Filter tags').click();
    await button('Include Crew').click();
    await button('Apply filters').click();
    await expect(page.getByRole('dialog', { name: 'Filter tags' })).toBeHidden();
    await page.reload();
    await expect(button('Filter tags')).toContainText('(1)');
    await expect(tom).toBeVisible();
    await expect(seraphina).toHaveCount(0);
    expect(saved()).toMatchObject({
        extra: { keep: 'unrelated' },
        tags: expect.arrayContaining([
            expect.objectContaining(groupTag),
            expect.objectContaining({ id, name: 'Crew' }),
        ]),
        tag_map: { '123': [groupTag.id], 'Old Tom.png': [id] },
    });
});
