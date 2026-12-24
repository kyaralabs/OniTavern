import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from '../util/e2e-fixtures.ts';
import { restoreGoldenData } from './golden-utils.ts';
import { openChat, openGoldenApp, readWorldInfoScans, sendMessage, waitForGeneration } from './legacy-actions.js';
import { openGoldenAppWithVite } from './vite-prompts.ts';
import { openNewPreviewChat, sendPreviewMessage } from './preview-actions.ts';

for (const [mode, open] of Object.entries({ native: openGoldenApp, Vite: openGoldenAppWithVite, '/next': null })) {
    test.describe(`World Info (${mode})`, () => {
        const openMira = open
            ? async (page: Page) => {
                  await open(page);
                  await openChat(page, { avatar: 'Mira.png', chat: null });
              }
            : (page: Page) => openNewPreviewChat(page, 'Mira');
        const send = open ? sendMessage : sendPreviewMessage;
        const wait = open
            ? waitForGeneration
            : (page: Page) => expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeHidden();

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
            await openMira(page);
            await send(page, 'What can I see from the harbour?');
            await expect.poll(() => mock.generations.length).toBe(1);
            await wait(page);
            const bodies = mock.generations.map((request) => request.body);
            expect(JSON.stringify(bodies, null, 4) + '\n').toMatchSnapshot('world-info-filters-and-outlets.json');
        });

        test('overlapping global, persona, primary and additional books', async ({ page, server, mock }) => {
            restoreGoldenData(server.dataRoot, mock.url, (s) => {
                Object.assign(s.world_info_settings.world_info, {
                    globalSelect: ['Signal flags'],
                    charLore: [{ name: 'Mira', extraBooks: ['Signal flags', 'Compass', 'Harbour log'] }],
                });
                s.power_user.persona_description_lorebook = 'Compass';
                s.power_user.persona_descriptions['persona-ivy.png'].lorebook = 'Compass';
            });
            for (const [index, title] of ['Signal flags', 'Compass', 'Harbour log'].entries()) {
                const entry = { uid: 0, constant: true, key: [], order: 10 + index, position: 0, content: title };
                fs.writeFileSync(
                    path.join(server.userDir, 'worlds', title + '.json'),
                    JSON.stringify({ entries: { 0: entry } }),
                );
            }
            await openMira(page);
            await send(page, 'Is the lamp lit?');
            await expect.poll(() => mock.generations.length).toBe(1);
            await wait(page);
            const bodies = mock.generations.map((request) => request.body);
            expect(JSON.stringify(bodies, null, 4) + '\n').toMatchSnapshot('world-info-links.json');
        });

        if (!open) return;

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
