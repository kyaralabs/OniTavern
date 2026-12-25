import fs from 'node:fs';
import path from 'node:path';
import { read } from '../../src/character-card-parser.ts';
import { SERAPHINA, connectToMock } from '../journeys/journey-utils.ts';
import { test, expect } from '../util/e2e-fixtures.ts';

test('a tested display script moves to the card and runs only after consent', async ({ page, server, mock }) => {
    connectToMock(server, mock);
    const avatar = SERAPHINA.chatFolder + '.png';
    const card = path.join(server.userDir, 'characters', avatar);
    const original = JSON.parse(read(fs.readFileSync(card))).data;
    const directory = path.join(server.userDir, 'chats', SERAPHINA.chatFolder);
    fs.mkdirSync(directory, { recursive: true });
    const file = path.join(directory, 'Pier.jsonl');
    const history = '{"chat_metadata":{"integrity":"original"}}\n{"name":"Seraphina","mes":"Welcome!"}';
    fs.writeFileSync(file, history);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/next#settings?file=Pier&avatar=' + avatar);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await page.getByRole('button', { name: /Regex Find/ }).click();
    await button('New script').click();
    await page.getByLabel('Script name').fill('Greeting');
    await page.getByLabel('Find', { exact: true }).fill('/Welcome/g');
    await page.getByLabel('Replace with').fill('Hello {{char}}');
    await page.getByLabel('AI replies').check();
    await page.getByText('Test script', { exact: true }).click();
    await page.getByLabel('Test input').fill('Welcome.');
    await expect(page.getByText('Hello Seraphina.', { exact: true })).toBeVisible();
    await button('Save script').click();
    await button('Select').click();
    await page.getByLabel('Select Greeting').check();
    page.once('dialog', (dialog) => dialog.accept());
    await button('Move to Character').click();
    await expect(page.getByLabel('Allow scripts from Seraphina')).not.toBeChecked();
    await button('Close regex').click();
    await button('Close').click();
    await expect(page.getByRole('article')).toContainText('Welcome!');
    await button('Allow scripts').click();
    await expect(page.getByRole('article')).toContainText('Hello Seraphina!');
    await page.reload();
    await expect(page.getByRole('article')).toContainText('Hello Seraphina!');
    expect(fs.readFileSync(file, 'utf8')).toBe(history);

    // Failing to save the destination must leave the only copy on the card.
    await page.goto('/next#settings?file=Pier&avatar=' + avatar);
    await page.getByRole('button', { name: /Regex Find/ }).click();
    await button('Character').click();
    await button('Select').click();
    await page.getByLabel('Select Greeting').check();
    await page.route('**/api/settings/save', (route) => route.fulfill({ status: 500 }));
    page.once('dialog', (dialog) => dialog.accept());
    await button('Move to Global').click();
    await expect(page.getByRole('dialog', { name: 'Regex scripts' }).getByRole('alert')).toContainText('Reload');

    expect(JSON.parse(read(fs.readFileSync(card))).data).toEqual({
        ...original,
        extensions: {
            ...original.extensions,
            regex_scripts: [expect.objectContaining({ scriptName: 'Greeting', placement: [1, 2], markdownOnly: true })],
        },
    });
});
