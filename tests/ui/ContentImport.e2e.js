import fs from 'node:fs';
import path from 'node:path';
import { test, expect, openApp } from '../util/e2e-fixtures.ts';

test('importing a lorebook decodes a UTF-8 filename once and leaves a quoted name alone', async ({ page, server }) => {
    await openApp(page);
    for (const [name, parameter] of [
        ['海 %23', "filename*=UTF-8''%E6%B5%B7%20%2523.json"],
        ['sea%23', 'filename="sea%23.json"'],
    ]) {
        await page.route(
            '**/api/content/importUUID',
            (route) =>
                route.fulfill({
                    headers: { 'Content-Disposition': 'attachment; ' + parameter, 'X-Custom-Content-Type': 'lorebook' },
                    json: { entries: {} },
                }),
            { times: 1 },
        );
        await page.evaluate(async (id) => {
            const { importFromExternalUrl } = await import('/scripts/utils.js');
            await importFromExternalUrl(id);
        }, 'lorebooks/artist/' + name);
        expect(fs.existsSync(path.join(server.userDir, 'worlds', name + '.json'))).toBe(true);
    }
});
