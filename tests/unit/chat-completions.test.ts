import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { chat_completion_sources } from '#shared/prompt-constants.js';
import { setConfigFilePath } from '../../src/util.ts';
import requests from '../golden/__snapshots__/generation-parameters.json' with { type: 'json' };
import type { Visitor } from '../../src/routing.ts';
import { listen } from '../util/listen.ts';

const upstream = vi.hoisted(() => vi.fn());
vi.mock('node-fetch', () => ({ default: upstream }));
vi.mock('../../src/users.ts', () => ({ getCookieSecret: () => 'test' }));
vi.mock('../../src/endpoints/secrets.ts', () => ({ readSecret: () => 'test', SECRET_KEYS: {} }));

let server: Awaited<ReturnType<typeof listen>>;
beforeAll(async () => {
    setConfigFilePath('default/config.yaml');
    vi.stubEnv('SILLYTAVERN_CLAUDE_CACHINGATDEPTH', '0');
    vi.stubEnv('SILLYTAVERN_CLAUDE_ENABLESYSTEMPROMPTCACHE', 'true');
    const { router } = await import('../../src/endpoints/backends/chat-completions.ts');
    const user = { directories: {} } as Visitor;
    server = await listen(router, '/', user);
});
afterAll(() => {
    vi.unstubAllEnvs();
    return server.close();
});

async function generate(options: object) {
    upstream.mockReset().mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ content: [{ text: 'Hi' }], candidates: [{ content: { parts: [{ text: 'Hi' }] } }] }),
    });
    const response = await fetch(server.url + '/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
            'messages' in options ? options : { messages: [{ role: 'user', content: 'Hello' }], ...options },
        ),
    });
    expect(response.status).toBe(200);
    expect(upstream).toHaveBeenCalledOnce();
    return upstream.mock.calls[0][1];
}

test('provider request bodies match the recorded browser requests after server conversion', async () => {
    const bodies = [];
    for (const source of Object.values(chat_completion_sources)) {
        const request = requests[source as keyof typeof requests];
        expect(request?.chat_completion_source).toBe(source);
        const { body } = await generate(request);
        // Keep the exact outgoing JSON, including field order and omissions.
        bodies.push(`    ${JSON.stringify(source)}: ${body}`);
    }
    await expect(`{\n${bodies.join(',\n')}\n}\n`).toMatchFileSnapshot('../golden/__snapshots__/provider-bodies.json');
});

test('native parameters merge in order and remove fields after the provider builds its request', async () => {
    const { body, headers } = await generate({
        chat_completion_source: 'claude',
        model: 'claude-3-7-sonnet-latest',
        max_tokens: 512,
        reasoning_effort: 'low',
        stop: ['one', 'two'],
        additional_parameters: {
            include_body: [
                '- thinking: { budget_tokens: 1200, extra: true }',
                '- thinking: { budget_tokens: 1300 }',
                '- thinking.type: literal',
                '- stop_sequences: [end]',
            ].join('\n'),
            exclude_body: '[thinking.extra, thinking.type, max_tokens, absent.field]',
            include_headers: 'X-Api-Key: ignored\nX-Count: 2\nX-Flag: true',
        },
    });
    const data = JSON.parse(body);
    expect(data.thinking).toEqual({ type: 'enabled', budget_tokens: 1300 });
    expect(Object.hasOwn(data, 'thinking.type')).toBe(false);
    expect(data).not.toHaveProperty('max_tokens');
    expect(data.stop_sequences).toEqual(['end']);
    expect(headers).toMatchObject({ 'x-api-key': 'test', 'X-Count': '2', 'X-Flag': 'true' });
    expect(headers).not.toHaveProperty('X-Api-Key');
});

test('body overrides cannot switch the reply between JSON and an event stream', async () => {
    for (const stream of [false, true]) {
        const { body } = await generate({
            chat_completion_source: 'openai',
            model: 'gpt-4o',
            stream,
            additional_parameters: { include_body: 'stream: ' + !stream },
        });
        expect(JSON.parse(body).stream).toBe(stream);
    }
    const { body } = await generate({
        chat_completion_source: 'custom',
        custom_url: 'https://provider.example/v1',
        model: 'test',
        stream: true,
        custom_exclude_body: '- stream',
    });
    expect(JSON.parse(body).stream).toBe(true);
});

test('Custom uses its own YAML fields, including nested overrides of a generated schema', async () => {
    const { body, headers } = await generate({
        chat_completion_source: 'custom',
        custom_url: 'https://provider.example/v1',
        model: 'test',
        stop: ['old'],
        json_schema: { name: 'answer', value: { type: 'object' } },
        custom_include_body: 'response_format: { json_schema: { name: new } }\nstop: { mode: auto }',
        custom_exclude_body: 'response_format.json_schema.strict:',
        custom_include_headers: 'authorization: custom\nuser-agent: Client',
        additional_parameters: { exclude_body: 'model', include_headers: 'X-Other: ignored' },
    });
    expect(JSON.parse(body)).toMatchObject({ model: 'test', stop: { mode: 'auto' } });
    expect(JSON.parse(body).response_format).toEqual({
        type: 'json_schema',
        json_schema: { name: 'new', schema: { type: 'object' } },
    });
    expect(headers).toMatchObject({ Authorization: 'custom', 'User-Agent': 'Client', 'X-Title': 'SillyTavern' });
    expect(headers).not.toHaveProperty('X-Other');
});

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

test('Claude 5.5 can think and return structured output without a forced tool', async () => {
    const { body } = await generate({
        chat_completion_source: 'claude',
        model: 'claude-haiku-5-5',
        json_schema: { name: 'answer', value: { type: 'object' } },
        reasoning_effort: 'high',
        temperature: 0.6,
    });
    const request = JSON.parse(body);
    expect(request.output_config).toEqual({
        effort: 'high',
        format: { type: 'json_schema', schema: { type: 'object' } },
    });
    expect(request.thinking).toEqual({ type: 'adaptive' });
    expect(request).not.toHaveProperty('tool_choice');
    expect(request).not.toHaveProperty('temperature');
});

test.each([
    ['openrouter', '~anthropic/claude-sonnet-latest'],
    ['nanogpt', 'anthropic/claude-sonnet-5-5'],
])('%s marks both the system prompt and the requested Claude cache depth', async (source, model) => {
    const { body } = await generate({
        chat_completion_source: source,
        model,
        messages: [
            { role: 'system', content: 'Rules' },
            { role: 'user', content: 'Hi' },
        ],
    });
    const request: { messages: { content: { cache_control?: unknown }[] }[]; cache_control?: unknown } =
        JSON.parse(body);
    const marker = { type: 'ephemeral', ttl: '5m' };
    expect(request.messages.map((message) => message.content[0].cache_control)).toEqual([marker, marker]);
    expect(request.cache_control).toEqual(source === 'nanogpt' ? { enabled: true, ttl: '5m' } : undefined);
});

test('Gemini 4 caps output and sends thinking levels without sampling options', async () => {
    const { body } = await generate({
        chat_completion_source: 'makersuite',
        model: 'gemini-4-carbon',
        max_tokens: 65536,
        reasoning_effort: 'min',
        temperature: 0.6,
        top_p: 0.9,
        top_k: 5,
    });
    expect(JSON.parse(body).generationConfig).toEqual({
        maxOutputTokens: 32768,
        thinkingConfig: { thinkingLevel: 'LOW', includeThoughts: false },
    });
});
