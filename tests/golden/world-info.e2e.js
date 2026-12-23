import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '../util/e2e-fixtures.js';
import { restoreGoldenData } from './golden-utils.js';
import { openChat, openGoldenApp, readWorldInfoScans, sendMessage, waitForGeneration } from './legacy-actions.js';
import { openGoldenAppWithVite } from './vite-prompts.js';

for (const [mode, open] of Object.entries({ native: openGoldenApp, Vite: openGoldenAppWithVite })) {
    test.describe(`World Info (${mode})`, () => {
        test('legacy and 1.20 filters, default position and outlet order', async ({ page, server, mock }) => {
            restoreGoldenData(server.dataRoot, mock.url, (s) => {
                s.world_info_settings.world_info.globalSelect = ['Harbour Rules'];
                s.oai_settings.wi_format = '[Lore: {0}] {{outlet::weather}}';
            });
            // The first two entries use different filter formats. The first omits its position.
            const file = path.join(server.dataRoot, 'default-user/worlds/Harbour Rules.json');
            const book = JSON.parse(fs.readFileSync(file, 'utf8'));
            const outlet = { key: [], constant: true, position: 7, outletName: 'weather' };
            book.entries[2] = { ...outlet, uid: 2, order: 40, content: 'Fog by dusk.' };
            book.entries[3] = { ...outlet, uid: 3, order: 30, content: 'Calm until noon.' };
            fs.writeFileSync(file, JSON.stringify(book));
            await open(page);
            await openChat(page, { avatar: 'Mira.png', chat: null });
            await sendMessage(page, 'What can I see from the harbour?');
            await expect.poll(() => mock.generations.length).toBe(1);
            await waitForGeneration(page);
            const bodies = mock.generations.map((request) => request.body);
            expect(JSON.stringify(bodies, null, 4) + '\n').toMatchSnapshot('world-info-filters-and-outlets.json');
        });

        test('recursion, budget and timed effects across chat switches', async ({ page, server, mock }) => {
            restoreGoldenData(server.dataRoot, mock.url, (s) => {
                s.world_info_settings.world_info.globalSelect = ['Tides'];
                s.world_info_settings.world_info_budget_cap = 40;
                s.world_info_settings.world_info_overflow_alert = false;
            });
            const entries = {
                0: { uid: 0, order: 30, key: ['springtide'], content: 'Ebbmark', delay: 2, sticky: 2, cooldown: 2 },
                1: { uid: 1, order: 20, key: ['ebbmark'], content: 'Boats stay ashore.' },
                2: { uid: 2, order: 10, key: ['ebbmark'], content: 'High water. '.repeat(60) },
            };
            fs.writeFileSync(path.join(server.dataRoot, 'default-user/worlds/Tides.json'), JSON.stringify({ entries }));
            await open(page);
            await openChat(page, { avatar: 'Vela.png', chat: null });
            const scans = await readWorldInfoScans(page);
            expect(JSON.stringify(scans, null, 4) + '\n').toMatchSnapshot('world-info-scans.json');
        });
    });
}
