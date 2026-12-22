import fs from 'node:fs';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { OutboundMock, provider } from '../contract/util/outbound.js';
import { ApiClient, createDataRoot, startServer } from '../util/test-server.js';

const outbound = new OutboundMock();
const dataRoot = createDataRoot();
/** @type {Awaited<ReturnType<typeof startServer>>} */
let server;
/** @type {ApiClient} */
let api;

beforeAll(async () => {
    await outbound.start();
    server = await startServer({ dataRoot, env: { ...outbound.env, SILLYTAVERN_NANOGPT_USEDIRECTAPI: 'true' } });
    api = await new ApiClient(server.url).init();
}, 30_000);

afterAll(async () => {
    await server?.stop();
    await outbound.stop();
    fs.rmSync(dataRoot, { recursive: true, force: true });
});

test('NanoGPT direct mode downloads large images and reports generation errors', async () => {
    await api.post('/api/secrets/write', { key: 'api_key_nanogpt', value: 'sample' });
    const path = '/api/sd/nanogpt/generate';
    const target = 'POST /api/generate-image';
    const url = 'https://images.example/file';
    const bytes = Buffer.from([255, 0, 10]);
    outbound.answer = provider({
        [target]: [200, { data: [{ url }] }],
        'GET /file': (_, response) => {
            response.end(bytes);
        },
    });
    expect(await api.postJson(path, { prompt: 'A cat' })).toEqual({ image: bytes.toString('base64') });
    const calls = await outbound.takeRequests();
    expect(calls.map((request) => request.url)).toEqual(['https://api.nano-gpt.com/api/generate-image', url]);
    expect(calls[0].headers['x-api-key']).toBe('sample');
    expect(calls[1].headers).not.toHaveProperty('x-api-key');

    outbound.answer = provider({ [target]: [400, { error: 'Unsupported size' }] });
    const failure = await api.post(path, { prompt: 'A cat' });
    expect(failure.status).toBe(500);
    expect(await failure.json()).toEqual({ error: 'Unsupported size' });
    await outbound.takeRequests();
});

test('llama.cpp sends a model ID only in router mode and keeps the existing index separate', async () => {
    const source = { source: 'llamacpp', collectionId: 'places', apiUrl: 'http://local.example' };
    outbound.answer = provider({ 'POST /v1/embeddings': [200, { data: [{ index: 0, embedding: [1, 0] }] }] });
    for (const [hash, model] of ['', 'nomic'].entries()) {
        const items = [{ hash, text: 'east', index: 0 }];
        expect((await api.post('/api/vector/insert', { ...source, model, items })).status).toBe(200);
    }
    const calls = await outbound.takeRequests();
    expect(calls.map((request) => request.body)).toStrictEqual([
        { input: ['east'] },
        { input: ['east'], model: 'nomic' },
    ]);
    expect(await api.postJson('/api/vector/list', source)).toEqual([0]);
    expect(await api.postJson('/api/vector/list', { ...source, model: 'nomic' })).toEqual([1]);
});

test('Google speech sends a current model and omits unsupported settings on direct requests', async () => {
    const inlineData = { mimeType: 'audio/mpeg', data: 'AA==' };
    outbound.answer = provider({
        'POST /v1beta/models/gemini-3.8-flash-tts:generateContent': [
            200,
            { candidates: [{ content: { parts: [{ inlineData }] } }] },
        ],
    });
    const response = await api.post('/api/google/generate-native-tts', {
        model: 'gemini-2.5-pro-preview-tts',
        voice: 'Kore',
        text: 'Hello',
    });
    expect(response.status).toBe(200);
    const [request] = await outbound.takeRequests();
    expect(request.body).not.toHaveProperty('safetySettings');
});
