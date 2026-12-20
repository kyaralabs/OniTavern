import { expect, test, vi } from 'vitest';
import { setConfigFilePath } from '../../src/util.ts';
import { listen } from '../util/listen.js';

const upstream = vi.hoisted(() => vi.fn());
vi.mock('node-fetch', () => ({ default: upstream }));

test('Claude adds the thinking allowance to a numeric string token limit', async ({ onTestFinished }) => {
    setConfigFilePath('default/config.yaml');
    const { router } = await import('../../src/endpoints/backends/chat-completions.js');
    const { url, close } = await listen(router);
    onTestFinished(close);
    upstream.mockResolvedValueOnce({ ok: true, json: async () => ({ content: [{ text: 'Hi' }] }) });

    const response = await fetch(url + '/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            chat_completion_source: 'claude',
            reverse_proxy: 'https://proxy.example',
            proxy_password: 'test',
            model: 'claude-3-7-sonnet-latest',
            messages: [{ role: 'user', content: 'Hello' }],
            max_tokens: '512',
            reasoning_effort: 'low',
        }),
    });

    expect(response.status).toBe(200);
    expect(JSON.parse(upstream.mock.calls[0][1].body)).toMatchObject({
        max_tokens: 1536,
        thinking: { budget_tokens: 1024 },
    });
});
