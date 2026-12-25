import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getStringHash } from '../../shared/engine/strings.js';
import { readChats, replyInTurn, sendMessage } from '../journeys/journey-utils.ts';
import { expect, test } from '../util/e2e-fixtures.ts';
import { omitPreviewVariable, restoreGoldenData, savedVariables } from './golden-utils.ts';
import { sendPreviewMessage } from './preview-actions.ts';
import { executeScript, openScriptChat, scriptChat, scriptHosts } from './vite-prompts.ts';

for (const [mode, open] of Object.entries(scriptHosts)) {
    test(`Data Bank, file excerpts, recalled chat and vector lore (${mode})`, async ({ page, server, mock }) => {
        const { userDir } = server;
        rmSync(join(userDir, 'vectors'), { recursive: true, force: true });
        mkdirSync(join(userDir, 'user/files'), { recursive: true });
        function note(name: string, text: string) {
            const url = 'user/files/' + name;
            writeFileSync(join(userDir, url), text);
            return { url, name, size: text.length, created: 1 };
        }
        const global = note('Chart.txt', 'Reef bearing: south by east.');
        const hidden = note('Obsolete.txt', 'Reef bearing: wrong.');
        const card = note('Log.txt', 'Reef tides turn at dusk.');
        const local = note('Map.txt', 'The reef marks the passage.');
        const document = note('Notes.txt', 'Letters from home.|A reef sketch.|A shopping list.');
        restoreGoldenData(server.dataRoot, mock.url, (settings) => {
            omitPreviewVariable(settings);
            settings.power_user.user_prompt_bias = '';
            settings.world_info_settings.world_info.globalSelect = ['Routes'];
            Object.assign(settings.extension_settings, {
                attachments: [global, hidden],
                disabled_attachments: [hidden.url],
                character_attachments: { 'Vela.png': [card] },
                vectors: {
                    source: 'llamacpp',
                    server_url: mock.url,
                    enabled_files: true,
                    enabled_chats: true,
                    enabled_world_info: true,
                    include_wi: true,
                    protect: 1,
                    insert: 1,
                    query: 1,
                    size_threshold: 0,
                    force_chunk_delimiter: '|',
                    only_custom_boundary: true,
                    chunk_count: 1,
                    file_template_db: '{{char}}’s charts:\n{{text}}',
                    template: 'Recall: {{text}}',
                },
            });
        });
        const entries = {
            0: { uid: 0, key: ['unspoken'], vectorized: true, position: 0, content: 'The reef shelters a wreck.' },
            1: { uid: 1, key: ['bearing'], position: 0, content: 'The compass is broken.' },
        };
        writeFileSync(join(userDir, 'worlds/Routes.json'), JSON.stringify({ entries }));
        const [{ file, header, messages }] = readChats(server, 'Vela');
        const text = 'I saw the reef once.';
        const rows = [
            { ...header, chat_metadata: { integrity: 'charts', attachments: [local] } },
            ...messages,
            { name: 'Ivy', is_user: true, mes: text, extra: {} },
            { name: 'Vela', is_user: false, mes: 'Read these.', extra: { files: [document] } },
        ];
        const path = join(userDir, 'chats/Vela', file);
        writeFileSync(path, rows.map((row) => JSON.stringify(row)).join('\n'));
        await openScriptChat(page, open);
        const { token } = await (await page.request.get('/csrf-token')).json();
        const insert = await page.request.post('/api/vector/insert', {
            headers: { 'X-CSRF-Token': token },
            data: {
                source: 'llamacpp',
                apiUrl: mock.url,
                collectionId: scriptChat,
                items: [{ text, hash: getStringHash(text), index: 1 }],
            },
        });
        expect(insert.ok()).toBe(true);
        await executeScript(
            page,
            !open,
            [
                '/databank-list field=name | /setvar key=names',
                '/data-bank-get source=character Log.txt | /setvar key=log',
                '/vector-files-state | /setvar key=enabled',
                '/db-search return=chunks source=chat reef | /setvar key=found',
                '/vector-files-prompt source=character | /setvar key=prompt',
            ].join(' || '),
        );
        await expect.poll(() => savedVariables(path)).toHaveProperty('prompt');
        replyInTurn(mock, ['Look for the broken mast.']);
        await (open ? sendMessage : sendPreviewMessage)(page, 'Where is the reef?');
        await expect.poll(() => readChats(server, 'Vela')[0].messages.at(-1)?.mes).toBe('Look for the broken mast.');
        const result = { variables: savedVariables(path), requests: mock.generations.map((r) => r.body) };
        expect(JSON.stringify(result, null, 4) + '\n').toMatchSnapshot('vector-retrieval.json');
    });

    test(`summarized query and automatic chat indexing (${mode})`, async ({ page, server, mock }) => {
        rmSync(join(server.userDir, 'vectors'), { recursive: true, force: true });
        restoreGoldenData(server.dataRoot, mock.url, (settings) => {
            omitPreviewVariable(settings);
            settings.power_user.user_prompt_bias = '';
            Object.assign(settings.extension_settings, {
                vectors: {
                    source: 'llamacpp',
                    server_url: mock.url,
                    enabled_chats: true,
                    query: 1,
                    protect: 1,
                    summarize: true,
                    summarize_sent: true,
                    summary_threshold: 60,
                    summary_prompt: 'Write one line about this message.',
                },
            });
        });
        await openScriptChat(page, open);
        replyInTurn(mock, ['Ivy wants to chart the reef.', 'Use the old compass.']);
        const indexed = page.waitForResponse('**/api/vector/insert', { timeout: 10000 });
        await (open ? sendMessage : sendPreviewMessage)(
            page,
            'I drew the reef from memory. How should we check the bearings against the old charts?',
        );
        const insert = await indexed;
        expect(insert.ok()).toBe(true);
        const { collectionId, items } = insert.request().postDataJSON();
        const result = { collectionId, items, requests: mock.generations.map((r) => r.body) };
        expect(JSON.stringify(result, null, 4) + '\n').toMatchSnapshot('vector-summary.json');
    });
}
