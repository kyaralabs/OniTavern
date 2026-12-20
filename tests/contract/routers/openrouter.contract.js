import { describe, expect, test } from 'vitest';

import { provider } from '../util/outbound.js';
import { usePair } from '../util/pair.js';

describe('OpenRouter: models, credits and pictures', () => {
    const servers = usePair();
    const API = 'https://openrouter.ai/api/v1';
    /** What both servers asked the provider, as lines. */
    const asked = async () =>
        (await servers.pair.sameOutbound()).map((request) => `${request.method} ${request.url} ${request.state}`);
    /** @type {(visitor: Awaited<ReturnType<typeof servers.open>>) => Promise<void>} */
    const giveKey = async (visitor) => {
        await visitor.same({ path: '/api/secrets/write', json: { key: 'api_key_openrouter', value: 'a key' } }, 200);
    };
    /** A model, with what it takes and what it gives. */
    const model = (id, name, input, output) => ({
        id,
        name,
        architecture: { input_modalities: input, output_modalities: output },
    });
    const MODELS = [
        model('z/vision', 'Vision Z', ['text', 'image'], ['text']),
        model('a/vision', 'Vision A', ['image'], ['text']),
        model('a/embed', 'Embed A', ['text'], ['embeddings']),
        model('a/paint', 'Paint A', ['text'], ['image', 'text']),
        model('b/paint', undefined, ['text'], ['image']),
        model('c/talk', 'Talk', ['text'], ['text']),
        { id: 'no/architecture', name: 'Bare' },
        { id: 'odd/modalities', architecture: { input_modalities: 'image', output_modalities: ['text'] } },
        { name: 'No id', architecture: { input_modalities: ['image'], output_modalities: ['text'] } },
    ];

    test('without a key, the provider is not asked for credits or a picture', async () => {
        const visitor = await servers.open();
        const credits = await visitor.same({ path: '/api/openrouter/credits', json: {} }, 400);
        expect(credits.text).toBe('Bad Request');
        expect(credits.headers['content-type']).toEqual(['text/plain; charset=utf-8']);
        const picture = await visitor.same(
            { path: '/api/openrouter/image/generate', json: { model: 'a/paint', prompt: 'A cat' } },
            400,
        );
        expect(picture.json).toEqual({ error: 'OpenRouter API key not found' });
        expect(picture.headers['content-type']).toEqual(['application/json; charset=utf-8']);
        expect(await asked()).toEqual([]);
    });

    test('the providers of a model', async () => {
        const visitor = await servers.open();
        const route = '/api/openrouter/models/providers';
        const endpoints = [{ provider_name: 'Zoë ☂' }, { provider_name: 'Other' }, { name: 'nameless' }];
        servers.pair.answerOutbound(
            provider({ 'GET /api/v1/models/a/vision/endpoints': [200, { data: { endpoints } }] }),
        );
        const listed = await visitor.same({ path: route, json: { model: 'a/vision' } }, 200);
        expect(listed.json).toEqual(['Zoë ☂', 'Other', null]);
        expect(listed.headers['content-type']).toEqual(['application/json; charset=utf-8']);
        const [providers] = await servers.pair.sameOutbound();
        expect(providers).toMatchObject({
            method: 'GET',
            url: `${API}/models/a/vision/endpoints`,
            headers: { accept: 'application/json' },
            state: 'answered',
        });

        // A model that the provider does not know, an answer without endpoints, and no model at all.
        expect((await visitor.same({ path: route, json: { model: 'no/such' } }, 200)).json).toEqual([]);
        servers.pair.answerOutbound(provider({ 'GET /api/v1/models/a/vision/endpoints': [200, { data: {} }] }));
        expect((await visitor.same({ path: route, json: { model: 'a/vision' } }, 200)).json).toEqual([]);
        expect(await asked()).toEqual([
            `GET ${API}/models/no/such/endpoints answered`,
            `GET ${API}/models/a/vision/endpoints answered`,
        ]);
        const schemaIssue = 'body.model (invalid type)';
        await visitor.same({ path: route, json: {}, schemaIssue }, 200);
        await servers.pair.expectReferenceOutbound(`GET ${API}/models/undefined/endpoints`);

        servers.pair.answerOutbound(provider({ 'GET /api/v1/models/a/vision/endpoints': [200, { data: 7 }] }));
        expect((await visitor.same({ path: route, json: { model: 'a/vision' } }, 200)).json).toEqual([]);
        servers.pair.answerOutbound(
            provider({ 'GET /api/v1/models/a/vision/endpoints': [200, { data: { endpoints: 'x' } }] }),
        );
        expect((await visitor.same({ path: route, json: { model: 'a/vision' } }, 500)).text).toBe(
            'Internal Server Error',
        );
        servers.pair.answerOutbound((request, response) => void response.end('<html>'));
        await visitor.same({ path: route, json: { model: 'a/vision' } }, 500);
        servers.pair.answerOutbound((request, response) => void response.destroy());
        await visitor.same({ path: route, json: { model: 'a/vision' } }, 500);
        await asked();
        // Without a body, as without a model.
        servers.pair.answerOutbound(
            provider({ 'GET /api/v1/models/undefined/endpoints': [200, { data: { endpoints } }] }),
        );
        expect((await visitor.same({ method: 'POST', path: route, schemaIssue }, 200)).json).toEqual([
            'Zoë ☂',
            'Other',
            null,
        ]);
        await servers.pair.expectReferenceOutbound(`GET ${API}/models/undefined/endpoints`);
    });

    test.for([
        ['multimodal', 'text', ['a/vision', 'z/vision', null]],
        ['embedding', 'embeddings', [{ id: 'a/embed', name: 'Embed A' }]],
        [
            'image',
            'image',
            [
                { value: 'a/paint', text: 'Paint A' },
                { value: 'b/paint', text: 'b/paint' },
            ],
        ],
    ])('the models that give %s', async ([route, output, expected]) => {
        const visitor = await servers.open();
        const path = `/api/openrouter/models/${route}`;
        servers.pair.answerOutbound(provider({ 'GET /api/v1/models': [200, { data: MODELS }] }));
        const listed = await visitor.same({ path, json: {} }, 200);
        expect(listed.json).toEqual(expected);
        expect(listed.headers['content-type']).toEqual(['application/json; charset=utf-8']);
        const [models] = await servers.pair.sameOutbound();
        expect(models).toMatchObject({
            method: 'GET',
            url: `${API}/models?output_modalities=${output}`,
            headers: { accept: 'application/json' },
            state: 'answered',
        });

        // A model without an id is not sorted.
        servers.pair.answerOutbound(provider({ 'GET /api/v1/models': [200, { data: [MODELS[8], MODELS[0]] }] }));
        await visitor.same({ method: 'POST', path }, 200);
        // A refusal, and an answer that holds no list: no model.
        servers.pair.answerOutbound(provider({ 'GET /api/v1/models': [503, { error: 'Busy.' }] }));
        expect((await visitor.same({ path, json: {} }, 200)).json).toEqual([]);
        servers.pair.answerOutbound(provider({ 'GET /api/v1/models': [200, { data: { models: MODELS } }] }));
        expect((await visitor.same({ path, json: {} }, 200)).json).toEqual([]);
        servers.pair.answerOutbound(provider({ 'GET /api/v1/models': [200, { data: [null, 7, 'text'] }] }));
        expect((await visitor.same({ path, json: {} }, 200)).json).toEqual([]);
        servers.pair.answerOutbound((request, response) => void response.end('<html>'));
        expect((await visitor.same({ path, json: {} }, 500)).text).toBe('Internal Server Error');
        servers.pair.answerOutbound((request, response) => void response.destroy());
        await visitor.same({ path, json: {} }, 500);
        expect(await asked()).toHaveLength(6);
    });

    test('the credits that are left', async () => {
        const visitor = await servers.open();
        await giveKey(visitor);
        const route = '/api/openrouter/credits';
        servers.pair.answerOutbound(
            provider({ 'GET /api/v1/credits': [200, { data: { total_credits: 10.5, total_usage: 2.25 } }] }),
        );
        const credits = await visitor.same({ path: route, json: {} }, 200);
        expect(credits.json).toEqual({ remaining: 8.25, total_credits: 10.5, total_usage: 2.25 });
        expect(credits.headers['content-type']).toEqual(['application/json; charset=utf-8']);
        expect(await servers.pair.sameOutbound()).toMatchObject([
            {
                method: 'GET',
                url: `${API}/credits`,
                headers: { accept: 'application/json', authorization: 'Bearer a key' },
                state: 'answered',
            },
        ]);

        for (const data of [{}, { data: null }, { data: { total_credits: 3 } }]) {
            servers.pair.answerOutbound(provider({ 'GET /api/v1/credits': [200, data] }));
            await visitor.same({ method: 'POST', path: route }, 200);
        }
        for (const data of [null, 'a text']) {
            servers.pair.answerOutbound(provider({ 'GET /api/v1/credits': [200, data] }));
            await visitor.same({ path: route, json: {} }, data === null ? 500 : 200);
        }
        servers.pair.answerOutbound(provider({ 'GET /api/v1/credits': [401, { error: 'No.' }] }));
        expect((await visitor.same({ path: route, json: {} }, 500)).text).toBe('Internal Server Error');
        servers.pair.answerOutbound((request, response) => void response.end('<html>'));
        await visitor.same({ path: route, json: {} }, 500);
        servers.pair.answerOutbound((request, response) => void response.destroy());
        await visitor.same({ path: route, json: {} }, 500);
        expect(await asked()).toHaveLength(8);
    });

    test('a picture is made', async () => {
        const visitor = await servers.open();
        await giveKey(visitor);
        const route = '/api/openrouter/image/generate';
        /** @type {(url: unknown) => void} */
        const answerWith = (url) =>
            servers.pair.answerOutbound(
                provider({
                    'POST /api/v1/chat/completions': [
                        200,
                        { choices: [{ message: { images: [{ image_url: { url } }] } }] },
                    ],
                }),
            );

        answerWith('data:image/webp;base64,UklGRg==');
        const made = await visitor.same({ path: route, json: { model: 'a/paint', prompt: 'A cat ☂' } }, 200);
        expect(made.json).toEqual({ format: 'webp', image: 'UklGRg==' });
        expect(made.headers['content-type']).toEqual(['application/json; charset=utf-8']);
        expect(await servers.pair.sameOutbound()).toMatchObject([
            {
                method: 'POST',
                url: `${API}/chat/completions`,
                headers: {
                    authorization: 'Bearer a key',
                    'content-type': 'application/json',
                    'http-referer': 'https://sillytavern.app',
                    'x-title': 'SillyTavern',
                },
                body: {
                    model: 'a/paint',
                    messages: [{ role: 'user', content: 'A cat ☂' }],
                    modalities: ['image'],
                    image_config: { aspect_ratio: '1:1' },
                },
                state: 'answered',
            },
        ]);

        // The shape that is asked for, a type that has no extension, and pictures that cannot be read.
        await visitor.same({ path: route, json: { model: 'a/paint', prompt: 'A cat', aspect_ratio: '16:9' } }, 200);
        const [wide] = await servers.pair.sameOutbound();
        expect(wide.body.image_config).toEqual({ aspect_ratio: '16:9' });
        answerWith('data:image/x-unknown;base64,AAAA');
        expect((await visitor.same({ path: route, json: { model: 'a/paint', prompt: 'A cat' } }, 200)).json).toEqual({
            format: 'png',
            image: 'AAAA',
        });
        for (const url of ['https://example.com/cat.png', 'data:;base64,AAAA', 'data:image/png;base64,', null]) {
            answerWith(url);
            await visitor.same({ path: route, json: { model: 'a/paint', prompt: 'A cat' } }, 500);
        }
        servers.pair.answerOutbound(provider({ 'POST /api/v1/chat/completions': [200, { choices: [] }] }));
        await visitor.same({ path: route, json: { model: 'a/paint', prompt: 'A cat' } }, 500);
        servers.pair.answerOutbound(provider({ 'POST /api/v1/chat/completions': [402, { error: 'Pay.' }] }));
        expect((await visitor.same({ path: route, json: { model: 'a/paint', prompt: 'A cat' } }, 500)).text).toBe(
            'Internal Server Error',
        );
        servers.pair.answerOutbound((request, response) => void response.end('<html>'));
        await visitor.same({ path: route, json: { model: 'a/paint', prompt: 'A cat' } }, 500);
        expect(await asked()).toHaveLength(8);

        // Without a model or a prompt, the provider is not asked.
        const missingBoth = 'body.model (expected string), body.prompt (expected string)';
        for (const { json, schemaIssue } of [
            { json: { model: 'a/paint' }, schemaIssue: 'body.prompt (expected string)' },
            { json: { prompt: 'A cat' }, schemaIssue: 'body.model (expected string)' },
            { json: { model: '', prompt: 'A cat' } },
            { json: {}, schemaIssue: missingBoth },
        ]) {
            const refused = await visitor.same({ path: route, json, schemaIssue }, 400);
            expect(refused.json).toEqual({ error: 'Model and prompt are required' });
        }
        await visitor.same({ method: 'POST', path: route, schemaIssue: missingBoth }, 400);
        expect(await asked()).toEqual([]);
    });
});
