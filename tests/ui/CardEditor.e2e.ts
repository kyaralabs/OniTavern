import fs from 'node:fs';
import path from 'node:path';
import { read as readCard } from '../../src/character-card-parser.ts';
import type { TavernCardV2 } from '../../src/types/spec-v2.ts';
import { test, expect } from '../util/e2e-fixtures.ts';

function installMira(userDir: string) {
    const fixture = new URL('../fixtures/golden-data/default-user/characters/Mira.png', import.meta.url);
    const file = path.join(userDir, 'characters', 'Mira.png');
    fs.copyFileSync(fixture, file);
    return file;
}

test('a phone can create a card and swipe through its greetings in a new chat', async ({ page, server }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/next');
    await page.getByRole('button', { name: 'Choose a character' }).click();
    await page.getByRole('button', { name: 'New character' }).click();
    const editor = page.getByRole('dialog', { name: 'New character' });
    const first = 'Welcome aboard, {{user}}.';
    const alternate = '{{char}} waves from the pier.';
    await editor.getByLabel('Name', { exact: true }).fill('Piper');
    await editor.getByLabel('Description').fill('A harbour pilot.');
    await editor.getByLabel('First message').fill(first);
    await editor.getByRole('button', { name: 'Add greeting' }).click();
    await editor.getByLabel('Alternate greeting 1').fill(alternate);
    await editor.getByRole('button', { name: 'Create character' }).click();
    await expect(editor).toBeHidden();

    const file = path.join(server.userDir, 'characters', 'Piper.png');
    expect(JSON.parse(readCard(fs.readFileSync(file)))).toMatchObject({
        data: { description: 'A harbour pilot.', first_mes: first, alternate_greetings: [alternate] },
    });
    await page.getByRole('button', { name: 'Piper', exact: true }).click();
    const greeting = page.getByRole('article');
    await expect(greeting).toContainText('Welcome aboard, User.');
    await page.getByRole('button', { name: 'Next swipe' }).click();
    await expect(greeting).toContainText('Piper waves from the pier.');
    await expect(page.getByText('Saving…', { exact: true })).toBeHidden();
});

test('retrying a failed definition edit preserves the draft, embedded lore and unknown card fields', async ({
    page,
    server,
}) => {
    const file = installMira(server.userDir);
    const original: TavernCardV2 = JSON.parse(readCard(fs.readFileSync(file)));
    await page.goto('/next');
    await page.getByRole('button', { name: 'Choose a character' }).click();
    await page.getByRole('button', { name: 'Edit Mira', exact: true }).click();
    const editor = page.getByRole('dialog', { name: 'Edit character' });
    await editor.getByText('Advanced', { exact: true }).click();
    const field = editor.getByLabel('Personality');
    await expect(field).toHaveValue(original.data.personality);
    const personality = 'Calm even in a gale.';
    await field.fill(personality);
    const save = editor.getByRole('button', { name: 'Save changes' });
    await page.route('**/api/characters/edit*', (route) => route.fulfill({ status: 503 }), { times: 1 });
    await save.click();
    await expect(editor.getByRole('alert')).toBeVisible();
    await expect(field).toHaveValue(personality);
    await save.click();
    await expect(editor).toBeHidden();
    const saved = JSON.parse(readCard(fs.readFileSync(file)));
    expect(saved.personality).toBe(personality);
    expect(saved.data).toEqual({ ...original.data, personality });
});

test('importing embedded lore keeps the card intact and edits only its additional links', async ({ page, server }) => {
    const file = installMira(server.userDir);
    const image = fs.readFileSync(file);
    const original: TavernCardV2 = JSON.parse(readCard(image));
    const other = { name: 'Other', extraBooks: ['North'] };
    const mira = { name: 'Mira', extraBooks: ['South', 'Gone', 'East'], custom: 1 };
    const links = { globalSelect: ['West'], charLore: [other, mira], custom: true };
    server.changeSettings(({ world_info_settings }) => (world_info_settings.world_info = links));
    await page.goto('/next');
    await page.getByRole('button', { name: 'Choose a character' }).click();
    await page.getByRole('button', { name: 'Edit Mira', exact: true }).click();
    const editor = page.getByRole('dialog', { name: 'Edit character' });
    await editor.getByText(/^Linked lore/).click();
    await expect(editor.getByLabel('Primary lorebook')).toHaveValue('Lumen Atlas');
    await editor.getByRole('checkbox', { name: 'Gone (missing)' }).uncheck();
    page.once('dialog', (dialog) => dialog.accept('Mira notes'));
    await editor.getByRole('button', { name: 'Import embedded book' }).click();
    await expect(editor.getByRole('checkbox', { name: 'Mira notes' })).toBeChecked();
    await editor.getByRole('button', { name: 'Save changes' }).click();
    await expect(editor).toBeHidden();
    expect(fs.readFileSync(file).equals(image)).toBe(true);
    const book = JSON.parse(fs.readFileSync(path.join(server.userDir, 'worlds', 'Mira notes.json'), 'utf8'));
    expect(book.originalData).toEqual(original.data.character_book);
    expect(book.entries[0]).toMatchObject({ uid: 0, key: ['wick'], position: 1, disable: false });
    const saved = JSON.parse(fs.readFileSync(path.join(server.userDir, 'settings.json'), 'utf8'));
    expect(saved.world_info_settings.world_info).toEqual({
        ...links,
        charLore: [other, { ...mira, extraBooks: ['South', 'East', 'Mira notes'] }],
    });
});

test('retrying additional links on a new card never creates a second character', async ({ page, server }) => {
    fs.writeFileSync(path.join(server.userDir, 'worlds', 'Harbour.json'), JSON.stringify({ entries: {} }));
    await page.goto('/next');
    await page.getByRole('button', { name: 'Choose a character' }).click();
    await page.getByRole('button', { name: 'New character' }).click();
    const editor = page.getByRole('dialog', { name: 'New character' });
    await editor.getByLabel('Name', { exact: true }).fill('Piper');
    await editor.getByText(/^Linked lore/).click();
    await editor.getByRole('checkbox', { name: 'Harbour' }).check();
    await page.route('**/api/settings/save', (route) => route.fulfill({ status: 503 }), { times: 1 });
    await editor.getByRole('button', { name: 'Create character' }).click();
    await expect(editor.getByRole('alert')).toContainText('Character saved.');
    await expect(editor.getByRole('checkbox', { name: 'Harbour' })).toBeChecked();
    await editor.getByRole('button', { name: 'Retry links' }).click();
    await expect(editor).toBeHidden();
    expect(fs.readdirSync(path.join(server.userDir, 'characters')).filter((name) => name.startsWith('Piper'))).toEqual([
        'Piper.png',
    ]);
    const saved = JSON.parse(fs.readFileSync(path.join(server.userDir, 'settings.json'), 'utf8'));
    expect(saved.world_info_settings.world_info.charLore).toContainEqual({ name: 'Piper', extraBooks: ['Harbour'] });
});
