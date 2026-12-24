import assert from 'node:assert/strict';
import { test, expect, ignoreSettingsSaves } from '../util/e2e-fixtures.ts';
import { MockServer } from '../util/mock-server.ts';
import { restoreGoldenData } from './golden-utils.ts';
import { openChat, openGoldenApp, readReplyStreams, sendMessage, waitForGeneration } from './legacy-actions.js';
import { openGoldenAppWithVite } from './vite-prompts.ts';

const delta = (value: object, index = 0) => ({ choices: [{ index, delta: value }] });
const tool = (args: string) => ({
    index: 0,
    id: 'call_1',
    type: 'function',
    function: { name: 'read', arguments: args },
});
const open = delta({ content: 'Café 🌊', tool_calls: [tool('{"page":')] });
const error = { error: { message: 'maximum context length exceeded' } };

const cases = {
    custom: {
        events: [
            delta({ reasoning_content: 'Look' }),
            open,
            delta({ tool_calls: [tool('2}')] }),
            { choices: [], usage: { prompt_tokens: 47 } },
        ],
    },
    stop: { events: [open], stop: true },
    error: { events: [open, error] },
    smooth: { events: [delta({ reasoning: 'ab', content: 'x' }), delta({ content: 'yz' })], smooth: true },
    swipes: {
        source: 'openai',
        events: [
            delta({ content: 'Alt' }, 1),
            { choices: [{ index: 0, delta: { content: 'A' }, logprobs: { content: [{ token: 'A', logprob: -1 }] } }] },
            delta({ content: ' two' }, 1),
        ],
    },
    claude: {
        events: [
            { delta: { thinking: 'Consider' } },
            { delta: { text: 'Ready' } },
            { content_block: { type: 'tool_use', id: 'id', name: 'read', input: {} } },
            { delta: { type: 'input_json_delta', partial_json: '{"page":' } },
            { delta: { type: 'input_json_delta', partial_json: '3}' } },
            { type: 'content_block_stop' },
        ],
    },
    cohere: {
        events: [
            { type: 'content-delta', delta: { message: { content: { text: 'Plan' } } } },
            { type: 'tool-call-start', delta: { message: { id: 'id', function: { name: 'read', arguments: '{' } } } },
            { type: 'tool-call-delta', delta: { message: { function: { arguments: '}' } } } },
        ],
    },
    makersuite: {
        events: [
            { candidates: [{ content: { parts: [{ thought: true, text: 'Think' }, { text: 'Hi' }] } }] },
            { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'YWJj' } }] } }] },
            { candidates: [{ content: { parts: [{ text: '', thoughtSignature: 'reply' }] } }] },
            { candidates: [{ content: { parts: [{ functionCall: { name: 'read' }, thoughtSignature: 'tool' }] } }] },
        ],
    },
    openrouter: {
        events: [
            delta({
                reasoning: 'Think',
                reasoning_details: [{ type: 'reasoning.encrypted', id: 'call_1', data: 'sig' }],
            }),
            delta({ tool_calls: [tool('{}')] }),
        ],
    },
    mistralai: { events: [delta({ content: [{ thinking: [{ text: 'Why' }] }, { text: 'Yes' }] })] },
    deepseek: { events: [delta({ reasoning_content: 'Hidden' }), delta({ content: 'Shown' })], hideThoughts: true },
    profile: {
        events: [delta({ content: 'Text' }), delta({ reasoning: 'Think', content: 'Other' }, 1), error],
        profile: true,
    },
};

// A late save on page close can turn streaming on in the next scenario.
test.beforeEach(async ({ page }) => ignoreSettingsSaves(page));

for (const [mode, load] of Object.entries({ native: openGoldenApp, Vite: openGoldenAppWithVite })) {
    test(`streamed replies piece by piece (${mode})`, async ({ page, server, mock }) => {
        restoreGoldenData(server.dataRoot, mock.url);
        await load(page);
        const pieces = await readReplyStreams(page, cases);
        expect(pieces).toMatchSnapshot('stream-pieces.json');
    });

    test(`a context error before the first piece retries only the request (${mode})`, async ({
        page,
        server,
        mock,
    }) => {
        restoreGoldenData(server.dataRoot, mock.url, (s) => {
            s.oai_settings.stream_openai = true;
        });
        await load(page);
        await openChat(page, { avatar: 'Vela.png', chat: 'Vela - 2025-07-01@09h00m00s' });
        mock.chatHandler = (_body, res) => {
            mock.chatHandler = (_body, retry) => {
                const stream = MockServer.startStream(retry);
                stream.send('The tide is turning.');
                stream.end();
            };
            res.writeHead(200, { 'Content-Type': 'text/event-stream' });
            res.end('data: ' + JSON.stringify(error) + '\n\n');
        };
        await sendMessage(page, 'Which way? {{incvar::visits}}');
        await expect.poll(() => mock.generations.length).toBe(2);
        await waitForGeneration(page);
        const bodies = mock.generations.map((request) => request.body);
        assert(bodies[0]?.messages && bodies[1]?.messages, 'Expected messages in both requests');
        expect(bodies[1].messages.length).toBeLessThan(bodies[0].messages.length);
        expect(JSON.stringify(bodies, null, 4) + '\n').toMatchSnapshot('stream-retry.json');
    });
}
