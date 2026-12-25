import type { Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chatRow } from '../../shared/contracts/responses.ts';
import { readChats, replyInTurn, sendMessage } from '../journeys/journey-utils.ts';
import { expect, test } from '../util/e2e-fixtures.ts';
import { omitPreviewVariable, restoreGoldenData } from './golden-utils.ts';
import { openChat, waitForGroupIdle } from './legacy-actions.js';
import { openPreviewChat, sendPreviewMessage } from './preview-actions.ts';
import { openScriptChat, scriptHosts } from './vite-prompts.ts';

for (const [mode, open] of Object.entries(scriptHosts)) {
    test(`Quick Reply triggers around a provider request (${mode})`, async ({ page, server, mock }) => {
        restoreGoldenData(server.dataRoot, mock.url, (settings) => {
            omitPreviewVariable(settings);
            settings.power_user.user_prompt_bias = '';
            settings.world_info_settings.world_info.globalSelect = ['Harbour'];
            Object.assign(settings.extension_settings, {
                quickReplyV2: {
                    isEnabled: true,
                    config: { setList: [{ set: 'Tide', isVisible: false }] },
                    characterConfigs: { 'Vela.png': { setList: [{ set: 'Signal', isVisible: true }] } },
                },
            });
        });
        writeFileSync(
            join(server.userDir, 'worlds', 'Harbour.json'),
            JSON.stringify({
                entries: {
                    0: {
                        uid: 0,
                        constant: true,
                        key: [],
                        order: 20,
                        position: 0,
                        automationId: 'sea',
                        content: 'At {{getvar::port}} the tide is {{getvar::tide}}.',
                    },
                },
            }),
        );
        const set = (name: string, replies: object[]) =>
            writeFileSync(
                join(server.userDir, 'QuickReplies', name + '.json'),
                JSON.stringify({
                    version: 2,
                    name,
                    qrList: replies.map((reply, i) => ({ id: i + 1, label: String(i), ...reply })),
                }),
            );
        set('Tide', [
            { executeOnStartup: true, message: '/setglobalvar key=departure sunrise' },
            { executeOnChatChange: true, message: '/setvar key=open {{char}}' },
            { executeBeforeGeneration: true, message: '/setvar key=port Saltmere' },
            { executeOnUser: true, message: '/setvar key=tide high | /setvar key=question {{lastMessage}}' },
            { automationId: 'sea', message: '/setvar key=activated yes' },
        ]);
        set('Signal', [
            { executeOnUser: true, message: '/setvar key=signal {{getglobalvar::departure}} at {{getvar::tide}} tide' },
            { executeOnAi: true, message: '/setvar key=seen {{lastMessage}}' },
        ]);
        await openScriptChat(page, open);
        const saved = () => chatRow.parse(readChats(server, 'Vela')[0].header).chat_metadata?.variables;
        await expect.poll(saved).toHaveProperty('seen');
        replyInTurn(mock, ['At the third bell.']);
        await (open ? sendMessage : sendPreviewMessage)(page, 'When do we sail?');
        await expect.poll(saved).toHaveProperty('seen', 'At the third bell.');
        const result = { variables: saved(), requests: mock.generations.map((request) => request.body) };
        expect(JSON.stringify(result, null, 4) + '\n').toMatchSnapshot('quick-reply-triggers.json');
    });

    const openWatch = open
        ? async (page: Page) => {
              await open(page);
              await openChat(page, { group: '1735689600000' });
          }
        : (page: Page) => openPreviewChat(page, '1735689600001');
    const wait = open
        ? waitForGroupIdle
        : (page: Page) => expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeHidden();

    test(`Quick Reply triggers see the drafted group member (${mode})`, async ({ page, server, mock }) => {
        restoreGoldenData(server.dataRoot, mock.url, (settings) => {
            omitPreviewVariable(settings);
            settings.power_user.user_prompt_bias = '';
            Object.assign(settings.extension_settings, {
                quickReplyV2: { isEnabled: true, config: { setList: [{ set: 'Watch', isVisible: false }] } },
            });
        });
        // The second speaker receives a scripted draft. The third uses send_if_empty.
        const roster = join(server.userDir, 'groups', '1735689600000.json');
        const group: typeof import('../fixtures/golden-data/default-user/groups/1735689600000.json') = JSON.parse(
            readFileSync(roster, 'utf8'),
        );
        group.members.push('Vela.png');
        writeFileSync(roster, JSON.stringify(group));
        const qrList = [
            { executeOnGroupMemberDraft: true, message: '/setvar key=turn {{getvar::turn}}[{{char}}]' },
            { executeBeforeGeneration: true, message: '/setvar key=turn {{getvar::turn}}:{{char}}' },
            { executeBeforeGeneration: true, message: '/if a={{char}} b=Bram {: /setinput First watch, report. :}' },
            { executeOnUser: true, message: '/setvar key=sent {{getvar::sent}}[{{lastMessage}}]' },
            { executeOnAi: true, message: '/if a={{char}} b=Bram {: /setinput Next question :}' },
            { executeOnAi: true, message: '/setvar key=heard {{getvar::heard}}[{{char}}: {{lastMessage}}]' },
        ].map((reply, i) => ({ id: i + 1, label: String(i), ...reply }));
        writeFileSync(
            join(server.userDir, 'QuickReplies', 'Watch.json'),
            JSON.stringify({ version: 2, name: 'Watch', qrList }),
        );
        await openWatch(page);
        replyInTurn(mock, ['All clear.', 'Lights out.', 'Watch complete.']);
        await (open ? sendMessage : sendPreviewMessage)(page, 'Report, please.');
        await expect.poll(() => mock.generations.length).toBe(3);
        await wait(page);
        const file = join(server.userDir, 'group chats', '1735689600001.jsonl');
        const saved = () =>
            chatRow.parse(JSON.parse(readFileSync(file, 'utf8').split('\n')[0])).chat_metadata?.variables;
        await expect.poll(saved).toHaveProperty('heard', expect.stringContaining('Watch complete.'));
        const result = { variables: saved(), requests: mock.generations.map((request) => request.body) };
        expect(JSON.stringify(result, null, 4) + '\n').toMatchSnapshot('quick-reply-group.json');
    });
}
