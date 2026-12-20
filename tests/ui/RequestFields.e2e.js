import fs from 'node:fs';
import path from 'node:path';
import { test, expect, openApp } from '../util/e2e-fixtures.js';
import { openCharacter, SERAPHINA } from '../journeys/journey-utils.js';

test('deleting a Quick Reply set sends only its name and removes its file', async ({ page, server }) => {
    await openApp(page);
    const name = 'Temporary replies';
    const file = path.join(server.userDir, 'QuickReplies', name + '.json');
    await page.evaluate(async (name) => {
        const { QuickReplySet } = await import('/scripts/extensions/quick-reply/src/QuickReplySet.js');
        const set = QuickReplySet.from({ name });
        QuickReplySet.list.push(set);
        await set.performSave();
    }, name);
    expect(fs.existsSync(file)).toBe(true);
    const request = page.waitForRequest('**/api/quick-replies/delete');
    await page.evaluate(async (name) => {
        const { QuickReplySet } = await import('/scripts/extensions/quick-reply/src/QuickReplySet.js');
        await QuickReplySet.get(name).delete();
    }, name);
    expect((await request).postDataJSON()).toEqual({ name });
    expect(fs.existsSync(file)).toBe(false);
});

test('a new character sends no fields from the previous character or chat', async ({ page }) => {
    await openApp(page);
    await page.locator('#rightNavDrawerIcon').click();
    await page.locator('#rm_button_create').click();
    await page.locator('#character_name_pole').fill('Rowan');
    const created = page.waitForResponse('**/api/characters/create');
    await page.locator('#create_button_label').click();
    const response = await created;
    expect(response.ok()).toBe(true);
    const form = response.request().postData();
    expect(form).toContain('name="ch_name"');
    for (const field of ['avatar_url', 'chat', 'create_date', 'last_mes']) {
        expect(form).not.toContain('name="' + field + '"');
    }
});

test('chat requests identify the character by avatar without the display name', async ({ page }) => {
    await openApp(page);
    const get = page.waitForRequest('**/api/chats/get');
    const save = page.waitForRequest('**/api/chats/save');
    await openCharacter(page, SERAPHINA.name);
    for (const request of await Promise.all([get, save])) {
        const body = request.postDataJSON();
        expect(body.avatar_url).toBeTruthy();
        expect(body).not.toHaveProperty('ch_name');
    }
});
