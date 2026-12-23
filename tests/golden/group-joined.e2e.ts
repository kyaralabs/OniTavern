import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from '../util/e2e-fixtures.ts';
import { restoreGoldenData } from './golden-utils.ts';
import { openChat, openGoldenApp, sendMessage, waitForGroupIdle } from './legacy-actions.js';
import { openPreviewChat, sendPreviewMessage } from './preview-actions.ts';
import { openGoldenAppWithVite } from './vite-prompts.ts';

type Group = typeof import('../fixtures/golden-data/default-user/groups/1735689600000.json');

for (const [mode, open] of Object.entries({ native: openGoldenApp, Vite: openGoldenAppWithVite, '/next': null })) {
    const openWatch = open
        ? async (page: Page, group: Group) => {
              await open(page);
              await openChat(page, { group: group.id });
          }
        : (page: Page, group: Group) => openPreviewChat(page, group.chat_id);
    const send = open ? sendMessage : sendPreviewMessage;
    const wait = open
        ? waitForGroupIdle
        : (page: Page) => expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeHidden();

    test(`joined group cards and muted members (${mode})`, async ({ page, server, mock }) => {
        restoreGoldenData(server.dataRoot, mock.url, (settings) => {
            settings.power_user.custom_stopping_strings = JSON.stringify(['\n{{notChar}}:']);
        });
        const file = path.join(server.userDir, 'groups', '1735689600000.json');
        const group: Group = JSON.parse(fs.readFileSync(file, 'utf8'));
        // Mira's examples join Bram's prompt. Her lorebook and depth prompt belong to her own turns.
        const joined = {
            ...group,
            members: [...group.members, 'Mira.png'],
            generation_mode: 2,
            disabled_members: ['Cora.png', 'Mira.png'],
            generation_mode_join_prefix: '[{{char}} <FIELDNAME>] ',
            generation_mode_join_suffix: ' [/{{char}}]',
        };
        fs.writeFileSync(file, JSON.stringify(joined));

        await openWatch(page, group);
        await send(page, 'On duty: {{groupNotMuted}}. Roster: {{group}}.');
        await expect.poll(() => mock.generations.length).toBe(1);
        await wait(page);
        const bodies = mock.generations.map((request) => request.body);
        expect(JSON.stringify(bodies, null, 4) + '\n').toMatchSnapshot('group-joined.json');
    });
}
