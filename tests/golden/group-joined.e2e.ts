import { openChat, sendMessage, waitForReply } from './actions.ts';
import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '../util/e2e-fixtures.ts';
import { restoreGoldenData } from './golden-utils.ts';

type Group = typeof import('../fixtures/golden-data/default-user/groups/1735689600000.json');

test('joined group cards and muted members', async ({ page, server, mock }) => {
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

    await openChat(page, group.chat_id);
    await sendMessage(page, 'On duty: {{groupNotMuted}}. Roster: {{group}}.');
    await expect.poll(() => mock.generations.length).toBe(1);
    await waitForReply(page);
    const bodies = mock.generations.map((request) => request.body);
    expect(JSON.stringify(bodies, null, 4) + '\n').toMatchSnapshot('group-joined.json');
});
