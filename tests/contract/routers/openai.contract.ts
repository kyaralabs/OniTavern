import assert from 'node:assert/strict';
import { describe, expect, test } from 'vitest';

import { provider } from '../util/outbound.ts';
import { usePair } from '../util/pair.ts';

describe('OpenAI-compatible APIs', () => {
    const servers = usePair({
        config: { requestOverrides: [{ hosts: ['custom.example'], headers: { 'X-Test': 'host' } }] },
    });

    test.for([
        { api: 'mistral', key: 'api_key_mistralai', url: 'https://api.mistral.ai/v1/chat/completions' },
        { api: 'xai', key: 'api_key_xai', url: 'https://api.x.ai/v1/chat/completions' },
    ])('$api captions use the selected destination and its credentials', async ({ api, key, url }) => {
        const visitor = await servers.open();
        const path = '/api/openai/caption-image';
        const json = { api, model: 'vision', image: 'data:image/png;base64,AA==', prompt: 'Describe this.' };
        const proxy = 'https://proxy.example/v1';
        const { pair } = servers;
        pair.answerOutbound(
            provider({ 'POST /v1/chat/completions': [200, { choices: [{ message: { content: 'A cat' } }] }] }),
        );

        await visitor.same({ path: '/api/secrets/write', json: { key, value: 'provider-key' } }, 200);
        await visitor.same({ path, json }, 200);
        expect(await pair.sameOutbound()).toMatchObject([{ url, headers: { authorization: 'Bearer provider-key' } }]);

        const proxied = { ...json, reverse_proxy: proxy, proxy_password: 'proxy-key' };
        expect((await visitor.same({ path, json: proxied }, 200)).json).toEqual({ caption: 'A cat' });
        // The reference overwrites the proxy URL after selecting its password. Only the destination changes.
        const original = await pair.reference.outbound.takeRequests();
        expect(original).toMatchObject([{ url, headers: { authorization: 'Bearer proxy-key' }, state: 'answered' }]);
        expect(await pair.candidate.outbound.takeRequests()).toEqual([
            { ...original[0], url: proxy + '/chat/completions' },
        ]);
    });

    function key(source: string) {
        return { path: '/api/secrets/write', json: { key: 'api_key_' + source, value: 'test-' + source } };
    }

    test('custom captions apply YAML changes before the host headers', async () => {
        const visitor = await servers.open();
        const json = {
            api: 'custom',
            model: 'remove-me',
            server_url: 'https://custom.example/v1',
            prompt: 'What is this?',
            image: 'data:image/png;base64,AA==',
            custom_include_body: 'temperature: 0.3',
            custom_exclude_body: '- model',
            custom_include_headers: 'X-Test: user\nX-Extra: value',
        };
        servers.pair.answerOutbound(
            provider({ 'POST /v1/chat/completions': [200, { choices: [{ message: { content: 'A cat' } }] }] }),
        );
        const answer = await visitor.same({ path: '/api/openai/caption-image', json }, 200);
        expect(answer.json).toEqual({ caption: 'A cat' });
        const [request] = await servers.pair.sameOutbound<{
            model?: string;
            temperature: number;
            messages: { content: [unknown, { image_url: { url: string } }] }[];
        }>();
        expect(request.headers).toMatchObject({ 'x-test': 'host', 'x-extra': 'value' });
        assert(request.body);
        expect(request.body.model).toBeUndefined();
        expect(request.body.temperature).toBe(0.3);
        expect(request.body.messages.at(-1)?.content[1].image_url.url).toBe(json.image);
    });

    test('Cohere reads its own caption format and distinguishes an empty answer from a refusal', async () => {
        const visitor = await servers.open();
        const request = {
            path: '/api/openai/caption-image',
            json: { api: 'cohere', image: 'data:image/png;base64,AA==' },
        };
        await visitor.same(request, 400);
        await visitor.same(key('cohere'), 200);
        servers.pair.answerOutbound(
            provider({ 'POST /v2/chat': [200, { message: { content: [{ text: 'A cat' }] } }] }),
        );
        expect((await visitor.same(request, 200)).json).toEqual({ caption: 'A cat' });
        servers.pair.answerOutbound(provider({ 'POST /v2/chat': [200, { choices: [] }] }));
        expect((await visitor.same(request, 500)).text).toBe('No caption found');
        servers.pair.answerOutbound((request, response) => {
            response.writeHead(429);
            response.end('Slow down');
        });
        expect((await visitor.same(request, 500)).text).toBe('Slow down');
        expect(await servers.pair.sameOutbound()).toHaveLength(3);
    });

    test('missing OpenAI keys or a missing custom speech endpoint stop the request locally', async () => {
        const visitor = await servers.open();
        await visitor.same({ path: '/api/openai/generate-voice', json: { text: 'Hello' } }, 400);
        await visitor.same(
            {
                path: '/api/openai/custom/generate-voice',
                json: {},
                schemaIssue: 'body.provider_endpoint (expected string)',
            },
            400,
        );
        await visitor.same({ path: '/api/openai/generate-image', json: {} }, 400);
        expect(await servers.pair.sameOutbound()).toEqual([]);
    });

    test.for([
        {
            route: 'generate-voice',
            source: 'openai',
            target: 'POST /v1/audio/speech',
            json: { text: 'Hi', instructions: 'Softly' },
        },
        {
            route: 'custom/generate-voice',
            source: 'custom_openai_tts',
            target: 'POST /speak',
            json: { input: 'Hi', provider_endpoint: 'https://voice.example/speak', response_format: 'wav' },
        },
    ])('$route returns only complete audio', async ({ route, source, target, json }) => {
        const visitor = await servers.open();
        const request = { path: '/api/openai/' + route, json };
        const audio = Buffer.from([0x49, 0x44, 0x33, 0, 0xff, 0xfb, 0x90, 0x80]);
        servers.pair.answerOutbound(
            provider({
                [target]: (call, response) => {
                    response.writeHead(206, { 'content-type': 'audio/wav' });
                    response.end(audio);
                },
            }),
        );
        if (source === 'custom_openai_tts') {
            await visitor.same({ ...request, path: '/api/openai/custom//generate-voice' }, 200);
            expect((await servers.pair.sameOutbound())[0].headers.authorization).toBe('Bearer');
        }
        await visitor.same(key(source), 200);
        const result = await visitor.same(request, 200);
        expect(result.raw.body).toEqual(audio);
        expect(result.headers['content-type']).toEqual(['audio/mpeg']);
        const [call] = await servers.pair.sameOutbound();
        expect(call.body).toMatchObject({
            input: 'Hi',
            response_format: json.response_format ?? 'mp3',
            voice: 'alloy',
        });
        expect(call.headers.authorization).toBe('Bearer test-' + source);

        servers.pair.answerOutbound((call, response) => {
            response.writeHead(200, { 'content-length': audio.length, connection: 'close' });
            response.end(audio.subarray(0, 3));
        });
        expect((await visitor.same(request, 500)).text).toBe('Internal server error');
        servers.pair.answerOutbound((call, response) => {
            response.writeHead(403);
            response.end('Denied');
        });
        expect((await visitor.same(request, 500)).text).toBe('Denied');
    });

    test('image generation forwards the whole request and keeps numeric JSON as data', async () => {
        const visitor = await servers.open();
        await visitor.same(key('openai'), 200);
        const request = {
            path: '/api/openai/generate-image',
            json: { model: 'gpt-image-1', prompt: 'A cat ☂', size: '1024x1024' },
        };
        const target = 'POST /v1/images/generations';
        for (const value of [{ data: [{ b64_json: 'AA==' }] }, 404]) {
            servers.pair.answerOutbound(provider({ [target]: [200, value] }));
            expect((await visitor.same(request, 200)).json).toEqual(value);
            expect((await servers.pair.sameOutbound())[0].body).toEqual(request.json);
        }
        servers.pair.answerOutbound(provider({ [target]: [429, { error: 'Wait' }] }));
        await visitor.same(request, 500);
        servers.pair.answerOutbound((call, response) => {
            response.end('{');
        });
        expect((await visitor.same(request, 500)).text).toBe('Internal server error');
    });

    test.for([
        {
            source: 'electronhub',
            route: 'electronhub/models',
            target: 'GET /v1/models',
            data: { data: [{ id: 'one', endpoints: ['/v1/embeddings'] }, { id: 'two' }] },
        },
        {
            source: 'chutes',
            route: 'chutes/models/embedding',
            target: 'GET /chutes/',
            data: { items: [{ slug: 'one', name: 'One' }] },
        },
        {
            source: 'nanogpt',
            route: 'nanogpt/models/embedding',
            target: 'GET /api/v1/embedding-models',
            data: { data: [{ id: 'one' }] },
        },
        {
            source: 'siliconflow',
            route: 'siliconflow/models/embedding',
            target: 'GET /v1/models',
            data: { data: [{ id: 'one' }] },
        },
        {
            source: 'workers_ai',
            route: 'workers-ai/models/embedding',
            target: 'GET /client/v4/accounts/A%2FB/ai/models/search',
            data: { result: [{ id: 'old', name: 'one' }] },
        },
    ])('$source model lists keep their fields and provider errors', async ({ source, route, target, data }) => {
        const visitor = await servers.open();
        const path = '/api/openai/' + route;
        const request = { path, json: { workers_ai_account_id: ' A/B ', siliconflow_endpoint: 'cn' } };
        await visitor.same(request, 400);
        await visitor.same(key(source), 200);
        if (source === 'workers_ai')
            await visitor.same({ path, json: {}, schemaIssue: 'body.workers_ai_account_id (invalid type)' }, 400);
        expect(await servers.pair.sameOutbound()).toEqual([]);
        servers.pair.answerOutbound(provider({ [target]: [200, data] }));
        const answer = await visitor.same(request, 200);
        expect(answer.json).toEqual(data.items ?? data.data ?? [{ id: 'one', name: 'one' }]);
        const [call] = await servers.pair.sameOutbound();
        expect(call.headers.authorization).toBe('Bearer test-' + source);
        if (source === 'nanogpt') expect(call.headers['accept-encoding']).toBe('identity');
        if (source === 'siliconflow') expect(new URL(call.url).host).toBe('api.siliconflow.cn');

        servers.pair.answerOutbound(provider({ [target]: [401, { error: 'Denied' }] }));
        const refusal = await visitor.same(request, 500);
        expect(refusal.headers['content-type']).toEqual(['text/html; charset=utf-8']);
        servers.pair.answerOutbound(provider({ [target]: [200, {}] }));
        await visitor.same(request, source === 'electronhub' ? 200 : 500);
        servers.pair.answerOutbound((call, response) => {
            response.end('{');
        });
        await visitor.same(request, 500);
    });
});
