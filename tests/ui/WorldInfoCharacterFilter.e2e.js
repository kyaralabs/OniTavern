import fs from 'node:fs';
import path from 'node:path';
import { test, expect, openApp } from '../util/e2e-fixtures.ts';
import { runScript } from '../golden/legacy-actions.js';

test('editing a World Info filter keeps uninstalled characters, tags and personas', async ({ page, server }) => {
    const file = 'Harbour Rules.json';
    const book = path.join(server.userDir, 'worlds', file);
    fs.copyFileSync(path.join(import.meta.dirname, '../fixtures/golden-data/default-user/worlds', file), book);
    const entries = () => JSON.parse(fs.readFileSync(book, 'utf8')).entries;
    const before = entries();
    await openApp(page);
    await page.evaluate(async () => (await import('/scripts/world-info.js')).openWorldInfoEditor('Harbour Rules'));
    const entry = page.locator('#world_popup_entries_list .world_entry[uid="0"]');
    await expect(entry.locator('textarea[name="comment"]')).toHaveAttribute('placeholder', 'harbour');
    await entry.locator('.inline-drawer-toggle').click();
    const persona = entry.getByRole('button', { name: /persona-ivy.png/ });
    await expect(persona).toContainText('Required');
    const saved = page.waitForResponse('**/api/worldinfo/edit');
    await persona.click();
    await saved;
    const edited = entries();
    expect(edited[1].characterFilter).toEqual(before[1].characterFilter);
    before[0].characterFilter[2].state = 'excluded';
    expect(edited[0].characterFilter).toHaveLength(4);
    expect(edited[0].characterFilter).toEqual(expect.arrayContaining(before[0].characterFilter));
    const read = '/getentryfield file="Harbour Rules" field=characterFilter 0';
    expect(JSON.parse(String(await runScript(page, read)))).toEqual(edited[0].characterFilter);
    const replacement = [{ type: 'persona', name: 'other.png', state: 'required' }];
    await runScript(
        page,
        '/setentryfield file="Harbour Rules" uid=0 field=characterFilter ' + JSON.stringify(replacement),
    );
    expect(JSON.parse(String(await runScript(page, read)))).toEqual(replacement);
});
