/**
 * Importing a character card from a file, then exporting it again as JSON and as PNG.
 */
import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '../util/e2e-fixtures.js';
import { REPO_ROOT } from '../util/test-server.js';
import { read as readCardPng } from '../../src/character-card-parser.ts';
import { connectToMock, lastMessage, messages, openConnectedApp } from './journey-utils.js';

const CARD_FILE = path.join(REPO_ROOT, 'tests', 'fixtures', 'journeys', 'Marlow.json');
const CARD = JSON.parse(fs.readFileSync(CARD_FILE, 'utf8'));

/**
 * The fields of the imported card, as they are in a card's data, except its lorebook. Other fields, which the
 * app adds, are left out.
 * @param {any} data Card data
 */
function cardFields(data) {
    const fields = Object.fromEntries(Object.keys(CARD.data).map((key) => [key, data[key]]));
    // Once its lorebook is imported, an export writes the book from it, with every entry setting filled in.
    delete fields.character_book;
    const { talkativeness, fav, depth_prompt } = data.extensions;
    fields.extensions = { talkativeness, fav, depth_prompt };
    return fields;
}

/**
 * Exports the open character in a format, from the export button of the character panel, and returns the file.
 * @param {import('@playwright/test').Page} page
 * @param {'json'|'png'} format
 * @returns {Promise<{ name: string, content: Buffer }>}
 */
async function exportCharacter(page, format) {
    // Picking a format in the export menu, which is outside the character panel, closes the panel: open it again.
    const panel = page.locator('#right-nav-panel');
    if (!(await panel.getAttribute('class'))?.includes('openDrawer')) {
        await page.locator('#rightNavDrawerIcon').click();
        await expect(panel).toHaveClass(/openDrawer/);
    }
    await page.locator('#export_button').click();
    const download = page.waitForEvent('download');
    await page.locator(`#export_format_popup .export_format[data-format="${format}"]`).click();
    const file = await download;
    const filePath = await file.path();
    return { name: file.suggestedFilename(), content: fs.readFileSync(filePath) };
}

/**
 * Imports the card file from the character list, like the user does, importing all its tags.
 * @param {import('@playwright/test').Page} page
 */
async function importCard(page) {
    await page.locator('#rightNavDrawerIcon').click();
    const chooser = page.waitForEvent('filechooser');
    await page.locator('#character_import_button').click();
    await (await chooser).setFiles(CARD_FILE);

    // The card has tags: the app asks which to import.
    const tagsPopup = page.locator('dialog[open]').filter({ hasText: 'Import Tags For Marlow' });
    await tagsPopup.getByText('Import All', { exact: true }).click();
    // Importing the tags shows a toast of its own, which may still be there.
    await expect(
        page.locator('#toast-container .toast-success', { hasText: 'Character Created: Marlow' }),
    ).toBeVisible();
}

/**
 * Opens the imported character from the character list, and answers the question about its embedded lorebook.
 * @param {import('@playwright/test').Page} page
 * @param {'Yes'|'No'} importLorebook
 */
async function openImportedCharacter(page, importLorebook) {
    await page.locator('#rm_print_characters_block .character_select').filter({ hasText: 'Marlow' }).click();
    const lorePopup = page.locator('dialog[open]').filter({ hasText: 'This character has an embedded World/Lorebook' });
    await lorePopup.getByText(importLorebook, { exact: true }).click();
    await expect(lorePopup).toBeHidden();
    await expect(lastMessage(page)).toHaveAttribute('ch_name', 'Marlow');
}

test('an imported character can be chatted with, and exports as JSON and PNG with its card', async ({
    page,
    server,
    mock,
}) => {
    connectToMock(server, mock);
    await openConnectedApp(page);

    await importCard(page);

    const listed = page.locator('#rm_print_characters_block .character_select').filter({ hasText: 'Marlow' });
    await expect(listed).toBeVisible();
    await expect(listed.locator('.tag')).toHaveText(['lighthouse', 'sea spray']);

    // The server saved it as a PNG card, with the card's data in it.
    const savedCard = path.join(server.userDir, 'characters', 'Marlow.png');
    await expect.poll(() => fs.existsSync(savedCard)).toBe(true);
    const savedData = JSON.parse(readCardPng(fs.readFileSync(savedCard))).data;
    expect(cardFields(savedData)).toEqual(cardFields(CARD.data));
    expect(savedData.character_book).toEqual(CARD.data.character_book);

    // Opening it shows its greeting, with the macros filled in, and offers to import its lorebook.
    await openImportedCharacter(page, 'Yes');
    await expect(messages(page)).toHaveCount(1);
    await expect(lastMessage(page).locator('.mes_text')).toHaveText('Mind the steps, User. They are slick with spray.');
    const lorebook = path.join(server.userDir, 'worlds', "Marlow's logbook.json");
    await expect.poll(() => fs.existsSync(lorebook)).toBe(true);
    const entries = Object.values(JSON.parse(fs.readFileSync(lorebook, 'utf8')).entries);
    const { name: bookName, entries: bookEntries } = CARD.data.character_book;
    expect(entries).toMatchObject(
        bookEntries.map((entry) => ({
            key: entry.keys,
            content: entry.content,
            characterFilter: entry.character_filter,
        })),
    );

    // Importing the lorebook opens it in the World Info panel. The user goes back to the character panel.
    // The panels slide: wait until the World Info panel is open and the character panel closed.
    await expect(page.locator('#WorldInfo')).toHaveClass(/openDrawer/);
    await expect(page.locator('#right-nav-panel')).toHaveClass(/closedDrawer/);
    await expect(page.locator('#world_editor_select option:checked')).toHaveText("Marlow's logbook");
    await page.locator('#rightNavDrawerIcon').click();
    await expect(page.locator('#right-nav-panel')).toHaveClass(/openDrawer/);

    // Its fields are in the character panel.
    await expect(page.locator('#character_name_pole')).toHaveValue('Marlow');
    await expect(page.locator('#description_textarea')).toHaveValue(CARD.data.description);
    await expect(page.locator('#firstmessage_textarea')).toHaveValue(CARD.data.first_mes);

    // Export as JSON: the same card, now linked to its imported lorebook.
    const json = await exportCharacter(page, 'json');
    expect(json.name).toBe('Marlow.json');
    const exported = JSON.parse(json.content.toString('utf8'));
    expect(exported).toMatchObject({ spec: 'chara_card_v3', spec_version: '3.0' });
    expect(cardFields(exported.data)).toEqual(cardFields(CARD.data));
    expect(exported.data.extensions.world).toBe("Marlow's logbook");
    expect(exported.data.character_book).toMatchObject({ name: bookName, entries: bookEntries });

    // Export as PNG: the same card, in the image.
    const png = await exportCharacter(page, 'png');
    expect(png.name).toBe('Marlow.png');
    const fromPng = JSON.parse(readCardPng(png.content));
    expect(fromPng.data).toEqual(exported.data);
    expect(JSON.parse(readCardPng(fs.readFileSync(savedCard))).data).toEqual(exported.data);

    // Exporting sends no generation request.
    expect(mock.generations).toHaveLength(0);
});

test('export saves a multiline edit and keeps the line breaks in untouched fields', async ({ page, server, mock }) => {
    connectToMock(server, mock);
    await openConnectedApp(page);
    await importCard(page);
    await openImportedCharacter(page, 'No');
    const description = 'Marlow keeps the lighthouse.\nThe lamp is always lit.';
    await page.locator('#description_textarea').fill(description);

    const exported = JSON.parse((await exportCharacter(page, 'json')).content.toString('utf8'));
    const saved = JSON.parse(readCardPng(fs.readFileSync(path.join(server.userDir, 'characters', 'Marlow.png'))));
    for (const card of [exported, saved]) {
        expect(card.description).toBe(description);
        expect(card.mes_example).toBe(CARD.data.mes_example);
        expect(cardFields(card.data)).toEqual({ ...cardFields(CARD.data), description });
    }
});
