import fs from 'node:fs';
import path from 'node:path';
import { read as readCard } from '../../src/character-card-parser.ts';
import type { TavernCardV2 } from '../../src/types/spec-v2.ts';
import { test, expect } from '../util/e2e-fixtures.ts';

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
    const fixture = new URL('../fixtures/golden-data/default-user/characters/Mira.png', import.meta.url);
    const file = path.join(server.userDir, 'characters', 'Mira.png');
    fs.copyFileSync(fixture, file);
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
