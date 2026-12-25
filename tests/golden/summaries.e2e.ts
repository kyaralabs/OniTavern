import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chatRow } from '../../shared/contracts/responses.ts';
import { readChats, replyInTurn, sendMessage } from '../journeys/journey-utils.ts';
import { expect, test, type WorkerServer } from '../util/e2e-fixtures.ts';
import { omitPreviewVariable, restoreGoldenData } from './golden-utils.ts';
import { sendPreviewMessage } from './preview-actions.ts';
import { executeScript, openScriptChat, scriptHosts } from './vite-prompts.ts';

function seedSummary(server: WorkerServer) {
    const [{ file, header, messages }] = readChats(server, 'Vela');
    const rows = [
        header,
        ...messages,
        { name: 'Ivy', is_user: true, mes: 'Where are we?', extra: { memory: 'Ivy found a sextant.' } },
        { name: 'Vela', is_user: false, mes: 'Near the outer reef.', extra: {} },
    ];
    writeFileSync(join(server.userDir, 'chats', 'Vela', file), rows.map((row) => JSON.stringify(row)).join('\n'));
}

function saved(server: WorkerServer) {
    const [{ header, messages }] = readChats(server, 'Vela');
    const variables = chatRow.parse(header).chat_metadata?.variables;
    const rows = messages.map((message) => {
        const { mes, extra } = chatRow.parse(message);
        return { mes, memory: extra?.memory };
    });
    return { variables, rows };
}

for (const [mode, open] of Object.entries(scriptHosts)) {
    test(`summarize the chat and a separate excerpt (${mode})`, async ({ page, server, mock }) => {
        restoreGoldenData(server.dataRoot, mock.url, (settings) => {
            omitPreviewVariable(settings);
            settings.power_user.user_prompt_bias = '';
            Object.assign(settings.extension_settings.memory, {
                memoryFrozen: true,
                SkipWIAN: true,
                prompt: 'Recap {{char}}’s journey in {{words}} words.',
                promptWords: 75,
                overrideResponseLength: 96,
            });
        });
        seedSummary(server);
        await openScriptChat(page, open);
        replyInTurn(mock, ['They reached the reef.', 'A storm approaches.', 'Off the western shoals.']);
        const script = [
            '/setvar key=before {{summary}}',
            '/summarize quiet=true | /setvar key=chat',
            '/summarize source=main prompt="Keep it short." Dark clouds roll in. | /setvar key=excerpt',
            '/setvar key=after {{summary}}',
            '/regenerate await=true',
        ];
        await executeScript(page, !open, script.join(' || '));
        await expect.poll(() => saved(server).rows.at(-1)?.mes).toBe('Off the western shoals.');
        await expect.poll(() => saved(server).variables).toHaveProperty('after');
        const result = { ...saved(server), requests: mock.generations.map((request) => request.body) };
        expect(JSON.stringify(result, null, 4) + '\n').toMatchSnapshot('summary-command.json');
    });

    test(`the previous summary triggers lore and a raw update covers one new message (${mode})`, async ({
        page,
        server,
        mock,
    }) => {
        restoreGoldenData(server.dataRoot, mock.url, (settings) => {
            omitPreviewVariable(settings);
            settings.power_user.user_prompt_bias = '';
            settings.world_info_settings.world_info.globalSelect = ['Equipment'];
            Object.assign(settings.extension_settings.memory, {
                promptInterval: 3,
                prompt_builder: 2,
                maxMessagesPerRequest: 1,
                prompt: 'Update the log for {{user}}.',
                template: 'Log: {{summary}}',
                position: 1,
                depth: 1,
                role: 2,
                scan: true,
            });
        });
        seedSummary(server);
        const entry = { uid: 0, key: ['sextant'], position: 0, content: 'The instrument is made of brass.' };
        writeFileSync(join(server.userDir, 'worlds', 'Equipment.json'), JSON.stringify({ entries: { 0: entry } }));
        await openScriptChat(page, open);
        replyInTurn(mock, ['Due west.', 'Ivy found a sextant by the reef.']);
        await (open ? sendMessage : sendPreviewMessage)(page, 'Which way?');
        await expect.poll(() => saved(server).rows[2]?.memory).toBe('Ivy found a sextant by the reef.');
        const result = { ...saved(server), requests: mock.generations.map((request) => request.body) };
        expect(JSON.stringify(result, null, 4) + '\n').toMatchSnapshot('summary-automatic.json');
    });
}
