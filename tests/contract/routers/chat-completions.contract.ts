import assert from 'node:assert/strict';
import { describe, expect, test } from 'vitest';

import type { SecretStateMap } from '../../../src/endpoints/secrets.ts';
import { provider } from '../util/outbound.ts';
import { usePair } from '../util/pair.ts';

const root = '/api/backends/chat-completions';
const status = root + '/status';
const generate = root + '/generate';
const account = { workers_ai_account_id: ' A/B ' };
const search = '/client/v4/accounts/A%2FB/ai/models/search';

function key(source: string) {
    return { path: '/api/secrets/write', json: { key: 'api_key_' + source, value: 'test' } };
}

describe('chat completion providers', () => {
    const servers = usePair();

    test('Cohere returns its original models before converting them for the log', async () => {
        const visitor = await servers.open();
        const request = { path: status, json: { chat_completion_source: 'cohere' } };
        await visitor.same(request, 400);
        await visitor.same(key('cohere'), 200);
        const data = { models: [{ name: 'command-r' }] };
        servers.pair.answerOutbound(provider({ 'GET /v1/models': [200, data] }));
        expect((await visitor.same(request, 200)).json).toEqual(data);
        const malformed = { models: [null] };
        servers.pair.answerOutbound(provider({ 'GET /v1/models': [200, malformed] }));
        expect((await visitor.same(request, 200)).json).toEqual(malformed);
        servers.pair.answerOutbound(provider({ 'GET /v1/models': [403, {}] }));
        expect((await visitor.same<{ error: boolean }>(request, 200)).json.error).toBe(true);
        servers.pair.answerOutbound(provider({ 'GET /v1/models': [200, 7] }));
        await visitor.same(request, 500);
        expect(await servers.pair.sameOutbound()).toHaveLength(4);
    });

    test('Azure checks the endpoint before probing the deployment', async () => {
        const visitor = await servers.open();
        const json = {
            chat_completion_source: 'azure_openai',
            azure_base_url: 'https://azure.example',
            azure_deployment_name: 'example',
            azure_api_version: '2025-04-01-preview',
        };
        await visitor.same(key('azure_openai'), 200);
        await visitor.same({ path: status, json: { ...json, azure_deployment_name: '' } }, 400);
        servers.pair.answerOutbound(provider({ 'GET /openai/models': [401, {}] }));
        await visitor.same({ path: status, json }, 401);
        servers.pair.answerOutbound(
            provider({
                'GET /openai/models': [200, {}],
                'POST /openai/deployments/example/chat/completions': [200, { model: 'gpt-4o' }],
            }),
        );
        expect((await visitor.same<{ data: unknown[] }>({ path: status, json }, 200)).json.data).toEqual([
            { id: 'gpt-4o' },
        ]);
        expect((await servers.pair.sameOutbound()).map((call) => call.method)).toEqual(['GET', 'GET', 'POST']);
    });

    test('a refused second page of Google models discards the first and marks the check for bypass', async () => {
        const visitor = await servers.open();
        await visitor.same(key('makersuite'), 200);
        servers.pair.answerOutbound((request, response) => {
            if (new URL(request.url).searchParams.get('pageToken') === 'next') {
                response.writeHead(429);
                response.end();
            } else {
                const models = [{ name: 'models/gemini', supportedGenerationMethods: ['generateContent'] }];
                response.end(JSON.stringify({ models, nextPageToken: 'next' }));
            }
        });
        const answer = await visitor.same({ path: status, json: { chat_completion_source: 'makersuite' } }, 200);
        expect(answer.json).toEqual({ error: true, bypass: true, data: { data: [] } });
        expect(await servers.pair.sameOutbound()).toHaveLength(2);
    });

    test('Workers AI names the models and forwards the status on refusal', async () => {
        const visitor = await servers.open();
        await visitor.same(key('workers_ai'), 200);
        const request = { path: status, json: { chat_completion_source: 'workers_ai', ...account } };
        servers.pair.answerOutbound(provider({ ['GET ' + search]: [200, { result: [{ name: 'chat' }] }] }));
        expect((await visitor.same<{ data: unknown[] }>(request, 200)).json.data).toEqual([
            { id: 'chat', name: 'chat' },
        ]);
        for (const code of [304, 429, 600]) {
            servers.pair.answerOutbound(provider({ ['GET ' + search]: [code, {}] }));
            await visitor.same(request, code);
        }
    });

    const messages = [{ role: 'user', content: 'Hello' }];

    test('a saved CometAPI key cannot route a stale request to another provider', async () => {
        const visitor = await servers.open();
        await visitor.same(key('cometapi'), 200);
        const json = {
            chat_completion_source: 'cometapi',
            model: 'old',
            messages,
            custom_url: 'https://example.invalid/v1',
        };
        for (const path of [status, generate]) {
            const { reference, candidate } = await visitor.send({ path, json });
            expect(reference.description.status).toBe(path === status ? 200 : 502);
            const unsupported = await visitor.send({ path, json: { ...json, chat_completion_source: 'unknown' } });
            expect(visitor.compare(unsupported, 400).json).toEqual({ error: true });
            expect(candidate.description).toEqual(unsupported.candidate.description);
        }
        expect(await servers.pair.sameOutbound()).toEqual([]);
        const keys = await visitor.same<SecretStateMap>({ path: '/api/secrets/read', json: {} }, 200);
        expect(keys.json.api_key_cometapi).toMatchObject([{ active: true }]);
        expect(keys.json.api_key_custom).toBeNull();
    });

    test('text completion models send a prompt even for a list of messages', async () => {
        const visitor = await servers.open();
        await visitor.same(key('openai'), 200);
        servers.pair.answerOutbound(provider({ 'POST /v1/completions': [200, { choices: [] }] }));
        const json = { chat_completion_source: 'openai', model: 'gpt-3.5-turbo-instruct', messages, stream: true };
        const answers = await visitor.send({ path: generate, json });
        // The reference predates the header for prompts rewritten by the server.
        answers.reference.description.headers = {
            ...answers.reference.description.headers,
            'x-prompt-transformed': ['1'],
        };
        visitor.compare(answers, 200);
        const [asked] = await servers.pair.sameOutbound<{ prompt: string; stream_options?: unknown }>();
        assert(asked.body);
        expect(asked.body.prompt).toContain('Hello');
        expect(asked.body.stream_options).toBeUndefined();
    });

    test('Cohere passes its own message, provider refusals and numeric HTTP statuses through', async () => {
        const visitor = await servers.open();
        await visitor.same(key('cohere'), 200);
        const request = { path: generate, json: { chat_completion_source: 'cohere', messages, model: 'command-r' } };
        const reply = { message: { content: [{ type: 'text', text: 'Hi' }] } };
        servers.pair.answerOutbound(provider({ 'POST /v2/chat': [200, reply] }));
        expect((await visitor.same(request, 200)).json).toEqual(reply);
        servers.pair.answerOutbound(provider({ 'POST /v2/chat': [429, { message: 'Busy' }] }));
        expect((await visitor.same(request, 500)).json).toEqual({ message: 'Busy' });
        servers.pair.answerOutbound(provider({ 'POST /v2/chat': [200, 404] }));
        expect((await visitor.same(request, 404)).text).toBe('Not Found');
        servers.pair.answerOutbound(provider({ 'POST /v2/chat': [200, 7] }));
        const invalid = await visitor.same<{ error: { code: string } }>(request, 502);
        expect(invalid.json.error.code).toBe('ERR_HTTP_INVALID_STATUS_CODE');
    });

    test('an unreadable success differs between AI21 and Claude', async () => {
        const visitor = await servers.open();
        servers.pair.answerOutbound((request, response) => {
            response.end('{');
        });
        await visitor.same(key('ai21'), 200);
        await visitor.same(key('claude'), 200);
        const answers = await visitor.send({
            path: generate,
            json: { chat_completion_source: 'ai21', messages, model: 'jamba' },
        });
        answers.reference.description.headers = {
            ...answers.reference.description.headers,
            'x-prompt-transformed': ['1'],
        };
        expect(visitor.compare(answers, 200).json).toEqual({ error: true });
        const claude = { chat_completion_source: 'claude', messages, model: 'claude-sonnet-5' };
        expect((await visitor.same({ path: generate, json: claude }, 500)).json).toEqual({ error: true });
        expect(await servers.pair.sameOutbound()).toHaveLength(2);
    });

    test.for([
        { source: 'cohere', model: 'command-r' },
        { source: 'claude', model: 'claude-sonnet-5' },
        { source: 'makersuite', model: 'gemini-3.7-flash' },
    ])('$source stops when the visitor leaves before or during a reply', async ({ source, model }) => {
        const visitor = await servers.open();
        await visitor.same(key(source), 200);
        const json = { chat_completion_source: source, model, messages, stream: true };
        servers.pair.answerOutbound(() => {});
        const early = await visitor.same((side) => {
            const controller = new AbortController();
            void side.outbound.asked().then(() => controller.abort());
            return { path: generate, json, leave: controller.signal, timeoutMs: 5000 };
        });
        expect(early).toMatchObject({ left: true, status: undefined });
        expect((await servers.pair.sameOutbound()).map((r) => r.state)).toEqual(['dropped']);

        servers.pair.answerOutbound((request, response) => {
            response.writeHead(200, { 'content-type': 'text/event-stream' });
            response.write('data: {"text":"Hi"}\n\n');
        });
        const during = await visitor.same(() => {
            const controller = new AbortController();
            return {
                path: generate,
                json,
                leave: controller.signal,
                onData: () => controller.abort(),
                timeoutMs: 5000,
            };
        }, 200);
        expect(during.left).toBe(true);
        expect((await servers.pair.sameOutbound()).map((r) => r.state)).toEqual(['dropped']);
    });

    test('a doubled slash at the old model list mount still works', async () => {
        const visitor = await servers.open();
        const path = root + '/multimodal-models';
        await visitor.same({ path: path + '//xai', json: {} }, 200);
        await visitor.same({ path: path + '///xai', json: {} }, 404);
        await visitor.same({ path: path + '/xai//', json: {} }, 404);
    });

    const image = { id: 'vision', input_modalities: ['image'] };
    const text = { id: 'text' };
    const capable = { id: 'vision', capabilities: { vision: true } };
    test.for([
        { source: 'pollinations', path: '/models', body: [{ ...image, name: 'vision' }, text] },
        {
            source: 'aimlapi',
            path: '/v1/models',
            body: { data: [{ id: 'vision', features: ['openai/chat-completion.vision'] }, text] },
        },
        { source: 'nanogpt', path: '/api/v1/models', body: { data: [capable, text] } },
        {
            source: 'electronhub',
            path: '/v1/models',
            body: { data: [{ id: 'vision', metadata: { vision: true } }, text] },
        },
        { source: 'chutes', path: '/v1/models', secret: 'chutes', body: { data: [image, text] } },
        { source: 'mistral', path: '/v1/models', secret: 'mistralai', body: { data: [capable, text] } },
        { source: 'xai', path: '/v1/language-models', secret: 'xai', body: { models: [image, text] } },
        {
            source: 'moonshot',
            path: '/v1/models',
            secret: 'moonshot',
            body: { data: [{ id: 'vision', supports_image_in: true }, text] },
        },
        {
            source: 'workers_ai',
            path: search,
            secret: 'workers_ai',
            body: { result: [{ name: 'vision', properties: [{ property_id: 'vision', value: 'true' }] }, text] },
        },
    ])('$source lists only models that accept images', async ({ source, path, secret, body }) => {
        const visitor = await servers.open();
        const request = { path: root + '/multimodal-models/' + source, json: account };
        if (secret) {
            expect((await visitor.same({ ...request, json: {} }, 200)).json).toEqual([]);
            expect(await servers.pair.sameOutbound()).toEqual([]);
            await visitor.same(key(secret), 200);
        }
        const target = 'GET ' + path;
        servers.pair.answerOutbound(provider({ [target]: [200, body] }));
        const expected = source === 'xai' ? ['vision', 'grok-4-0709'] : ['vision'];
        expect((await visitor.same(request, 200)).json).toEqual(expected);
        servers.pair.answerOutbound(provider({ [target]: [401, {}] }));
        expect((await visitor.same(request, 200)).json).toEqual([]);
        servers.pair.answerOutbound(provider({ [target]: [200, {}] }));
        const optional = ['pollinations', 'aimlapi', 'nanogpt', 'workers_ai'].includes(source);
        await visitor.same(request, optional ? 200 : 500);
        expect(await servers.pair.sameOutbound()).toHaveLength(3);
    });
});
