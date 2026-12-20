import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { setConfigFilePath } from '../../src/util.ts';
import { listen } from '../util/listen.js';

const upstream = vi.hoisted(() => vi.fn());
vi.mock('node-fetch', () => ({ default: upstream }));
vi.mock('../../src/users.ts', () => ({ getCookieSecret: () => 'test' }));
vi.mock('../../src/endpoints/secrets.ts', () => ({ readSecret: () => 'test', SECRET_KEYS: {} }));

/** @type {Awaited<ReturnType<typeof listen>>} */
let server;
beforeAll(async () => {
    setConfigFilePath('default/config.yaml');
    const { router } = await import('../../src/endpoints/backends/chat-completions.ts');
    const user = /** @type {import('../../src/routing.ts').Visitor} */ ({ directories: {} });
    server = await listen(router, '/', user);
});
afterAll(() => server.close());

/** @param {object} options */
async function generate(options) {
    upstream.mockReset().mockResolvedValueOnce({
        ok: true,
        json: async () => ({ content: [{ text: 'Hi' }], candidates: [{ content: { parts: [{ text: 'Hi' }] } }] }),
    });
    const response = await fetch(server.url + '/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: [{ role: 'user', content: 'Hello' }], ...options }),
    });
    expect(response.status).toBe(200);
    expect(upstream).toHaveBeenCalledOnce();
    return upstream.mock.calls[0][1];
}

test('Claude adds the thinking allowance to a numeric string token limit', async () => {
    const { body } = await generate({
        chat_completion_source: 'claude',
        model: 'claude-3-7-sonnet-latest',
        max_tokens: '512',
        reasoning_effort: 'low',
    });
    expect(JSON.parse(body)).toMatchObject({
        max_tokens: 1536,
        thinking: { budget_tokens: 1024 },
    });
});

test('Gemini sends only the image options the caller supplied', async () => {
    const options = { chat_completion_source: 'makersuite', model: 'gemini-3-pro-image', request_images: true };
    const defaults = await generate({ ...options, request_image_resolution: null });
    expect(JSON.parse(defaults.body).generationConfig).not.toHaveProperty('imageConfig');
    const wide = await generate({ ...options, request_image_aspect_ratio: '16:9' });
    expect(JSON.parse(wide.body).generationConfig.imageConfig).toEqual({ aspectRatio: '16:9' });
});

test('Fireworks uses the same session for numeric and string chat IDs, including zero', async () => {
    const options = { chat_completion_source: 'fireworks', model: 'test' };
    for (const id of [123, 0]) {
        const numeric = await generate({ ...options, chat_id: id });
        const text = await generate({ ...options, chat_id: String(id) });
        expect(numeric.headers['x-session-affinity']).toBeTruthy();
        expect(numeric.headers['x-session-affinity']).toBe(text.headers['x-session-affinity']);
    }
});
