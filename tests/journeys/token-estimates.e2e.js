import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '../util/e2e-fixtures.js';
import { MockServer } from '../util/mock-server.js';
import {
    SERAPHINA,
    connectToMock,
    openConnectedApp,
    openCharacter,
    sendMessage,
    waitForIdle,
    lastMessage,
} from './journey-utils.js';

test('a selected bias preset is retired once and a required user message cannot be silently dropped', async ({
    page,
    server,
    mock,
}) => {
    connectToMock(server, mock);
    server.changeSettings((s) => {
        s.oai_settings.bias_preset_selected = 'Anti-bond';
        s.oai_settings.bias_presets = { 'Anti-bond': [] };
        s.power_user.token_padding = 64;
        s.oai_settings.openai_max_context = 4096;
    });
    await openConnectedApp(page);
    await expect(page.getByText(/Logit bias was removed/)).toBeVisible();
    await openCharacter(page, SERAPHINA.name);
    await sendMessage(page, 'word '.repeat(4500));
    await expect(page.locator('.toast-error').filter({ hasText: 'your latest message' })).toBeVisible();
    await waitForIdle(page);
    expect(mock.generations).toHaveLength(0);
    await expect(lastMessage(page)).toHaveAttribute('is_user', 'true');
    await expect
        .poll(() => {
            const s = JSON.parse(fs.readFileSync(path.join(server.userDir, 'settings.json'), 'utf8'));
            return !(
                'bias_presets' in s.oai_settings ||
                'bias_preset_selected' in s.oai_settings ||
                'token_padding' in s.power_user
            );
        })
        .toBe(true);
});

for (const stream of [false, true]) {
    test(
        'retries a rejected prompt once without replaying macros, stream=' + stream,
        async ({ page, server, mock }) => {
            connectToMock(server, mock, { stream });
            await openConnectedApp(page);
            await openCharacter(page, SERAPHINA.name);
            mock.chatHandler = (_body, res) => {
                if (mock.generations.length === 1) {
                    MockServer.sendJson(res, 400, { error: { message: 'maximum context length exceeded' } });
                } else if (stream) {
                    const reply = MockServer.startStream(res);
                    reply.send('Success');
                    reply.end();
                } else MockServer.sendJson(res, 200, MockServer.completion('Success'));
            };
            await sendMessage(page, 'Are you there? {{incvar::visits}}');
            await expect(lastMessage(page).locator('.mes_text')).toHaveText('Success');
            await waitForIdle(page);
            expect(mock.generations).toHaveLength(2);
            const [first, second] = mock.generations.map((r) => r.body.messages);
            expect(second.length).toBeLessThan(first.length);
            expect(second.at(-1)).toEqual(first.at(-1));
            expect(second.at(-1).content).toContain('Are you there? 1');
        },
    );
}

test('a stream error after output shows the provider message without retrying', async ({ page, server, mock }) => {
    connectToMock(server, mock, { stream: true });
    await openConnectedApp(page);
    await openCharacter(page, SERAPHINA.name);
    mock.chatHandler = (_body, res) => {
        const stream = MockServer.startStream(res);
        stream.send('Partial');
        res.end('data: {"error":{"message":"prompt too long after output"}}\n\n');
    };
    await sendMessage(page, 'Can you hear me?');
    await expect(page.locator('.toast-error').filter({ hasText: 'prompt too long after output' })).toBeVisible();
    await waitForIdle(page);
    expect(mock.generations).toHaveLength(1);
});
