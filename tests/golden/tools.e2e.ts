import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { chatRow } from '../../shared/contracts/responses.ts';
import { readChats, replyInTurn, sendMessage } from '../journeys/journey-utils.ts';
import { expect, test } from '../util/e2e-fixtures.ts';
import { MockServer } from '../util/mock-server.ts';
import { omitPreviewVariable, restoreGoldenData, savedVariables } from './golden-utils.ts';
import { swipeRight } from './legacy-actions.js';
import { sendPreviewMessage } from './preview-actions.ts';
import { executeScript, openScriptChat, scriptChat, scriptHosts } from './vite-prompts.ts';

const register = [
    '/parser-flag STRICT_ESCAPING on',
    // The pair of backslashes ends the argument before the pipe only under strict escaping.
    String.raw`/let tide {: /pass high\\| /pass low :}`,
    '/let schema {"type":"object","properties":{"port":{"type":"string"}},"required":["port"]}',
    '/tools-register name=Tide displayName="Tide table" description="Read the tide" parameters={{var::schema}} formatMessage={: /pass Checking {{var::arg.port}} :} {: /setvar key=lastPort {{var::arg.port}} | /run tide | /pass {{var::arg.port}} at {{pipe}} tide :}',
    '/tool-register name=Local description="Local only" parameters={} shouldRegister={: /pass false :} {: /pass private :}',
    '/tool-invoke parameters={"port":"Harbor"} Tide | /setvar key=manual',
    '/tools-list return=object | /setvar key=tools',
].join(' || ');

for (const [mode, open] of Object.entries(scriptHosts)) {
    const swipe = open ? swipeRight : (page: Page) => page.getByRole('button', { name: 'New swipe' }).click();

    test(`registered tools, closure arguments and follow-up request (${mode})`, async ({ page, server, mock }) => {
        restoreGoldenData(server.dataRoot, mock.url, (settings) => {
            omitPreviewVariable(settings);
            settings.power_user.user_prompt_bias = '';
            settings.power_user.stscript.parser.flags[1] = false;
            settings.oai_settings.tool_call_recurse_limit = 1;
        });
        await openScriptChat(page, open);
        const variables = () => savedVariables(join(server.userDir, 'chats/Vela', scriptChat + '.jsonl'));
        await executeScript(page, !open, register);
        await expect.poll(variables).toHaveProperty('tools');
        mock.chatHandler = (_, res) => {
            const call = { id: 'call-1', type: 'function', function: { name: 'Tide', arguments: '{"port":"Pier"}' } };
            const message = { role: 'assistant', content: null, tool_calls: [call] };
            MockServer.sendJson(res, 200, { choices: [{ index: 0, finish_reason: 'tool_calls', message }] });
            replyInTurn(mock, ['The pier is dry.']);
        };
        await (open ? sendMessage : sendPreviewMessage)(page, 'Is it safe to dock?');
        const messages = () => readChats(server, 'Vela')[0].messages;
        await expect.poll(() => messages().at(-1)?.mes).toBe('The pier is dry.');
        await executeScript(page, !open, '/tool-unregister Local | /tool-list return=object | /setvar key=remaining');
        await expect.poll(variables).toHaveProperty('remaining');
        const result = {
            variables: variables(),
            invocations: chatRow.parse(messages().at(-2)).extra?.tool_invocations,
            requests: mock.generations.map((r) => r.body),
        };
        expect(JSON.stringify(result, null, 4) + '\n').toMatchSnapshot('tool-calling.json');
    });

    test(`streamed tool calls belong to the requested swipe (${mode})`, async ({ page, server, mock }) => {
        restoreGoldenData(server.dataRoot, mock.url, (settings) => {
            omitPreviewVariable(settings);
            settings.power_user.user_prompt_bias = '';
            settings.oai_settings.stream_openai = true;
        });
        const path = join(server.userDir, 'chats/Vela', scriptChat + '.jsonl');
        const user = { name: 'Ivy', is_user: true, mes: 'What time is low tide?', extra: {} };
        const reply = {
            name: 'Vela',
            is_user: false,
            mes: 'At four.',
            extra: {},
            swipe_id: 0,
            swipes: ['At four.'],
            swipe_info: [{ extra: {} }],
        };
        appendFileSync(path, '\n' + JSON.stringify(user) + '\n' + JSON.stringify(reply));
        await openScriptChat(page, open);
        await executeScript(page, !open, register);
        await expect.poll(() => savedVariables(path)).toHaveProperty('tools');
        mock.chatHandler = (_, res) => {
            const stream = MockServer.startStream(res);
            stream.send('Let me check.');
            for (const part of ['{"port":', '"Bay"}']) {
                const delta = {
                    tool_calls: [
                        { index: 0, id: 'call-2', type: 'function', function: { name: 'Tide', arguments: part } },
                    ],
                };
                res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta }] }) + '\n\n');
            }
            stream.end();
            replyInTurn(mock, ['Five in the morning.']);
        };
        await swipe(page);
        const saved = () => readChats(server, 'Vela')[0].messages.at(-1);
        await expect.poll(() => saved()?.mes).toBe('Five in the morning.');
        const result = {
            swipes: saved()?.swipes,
            calls: chatRow.parse(saved()).extra?.swipe_tool_calls,
            requests: mock.generations.map((r) => r.body),
        };
        expect(JSON.stringify(result, null, 4) + '\n').toMatchSnapshot('tool-swipe.json');
    });
}
