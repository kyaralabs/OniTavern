import { describe, expect, test, vi } from 'vitest';

import { provider } from '../util/outbound.js';
import { usePair } from '../util/pair.js';

describe('Google AI Studio and Vertex AI', () => {
    const servers = usePair();
    const proxy = { reverse_proxy: 'https://proxy.example/', proxy_password: 'proxy-key' };
    const studioJob = 'POST /v1beta/models/veo-3.1-generate-preview:predictLongRunning';
    const video = { path: '/api/google/generate-video', json: { ...proxy, prompt: 'A cat', seed: 0, seconds: 2 } };

    /** @param {object} part */
    const candidate = (part) => ({ candidates: [{ content: { parts: [part] } }] });

    test('a caption uses the stored Studio key and the original picture', async () => {
        const visitor = await servers.open();
        await visitor.same(
            { path: '/api/secrets/write', json: { key: 'api_key_makersuite', value: 'studio-key' } },
            200,
        );
        const request = {
            path: '/api/google/caption-image',
            json: { image: 'data:image/png;base64,AA==', prompt: 'Describe this.' },
        };
        const target = 'POST /v1beta/models/gemini-2.0-flash:generateContent';
        servers.pair.answerOutbound(provider({ [target]: [200, candidate({ text: 'A cat ☂' })] }));
        expect((await visitor.same(request, 200)).json).toEqual({ caption: 'A cat ☂' });
        const [caption] = await servers.pair.sameOutbound();
        expect(caption.headers['x-goog-api-key']).toBe('studio-key');
        expect(caption.body.contents[0].parts).toEqual([
            { text: 'Describe this.' },
            { inlineData: { mimeType: 'image/png', data: 'AA==' } },
        ]);

        servers.pair.answerOutbound(provider({ [target]: [429, { error: 'Busy' }] }));
        expect((await visitor.same(request, 500)).json).toEqual({ error: true });
        for (const data of [{}, candidate({})]) {
            servers.pair.answerOutbound(provider({ [target]: [200, data] }));
            await visitor.same(request, 500);
        }
    });

    test('a listed voice speaks through a Vertex proxy, with a WAV header only for raw PCM', async () => {
        const visitor = await servers.open();
        const list = await visitor.same({ path: '/api/google/list-native-voices', json: {} }, 200);
        const voice = list.json.voices[0].voice_id;
        const request = {
            path: '/api/google/generate-native-tts',
            json: { ...proxy, api: 'vertexai', model: 'tts', text: 'Hello', voice },
        };
        const target = 'POST /v1/publishers/google/models/tts:generateContent';
        const bytes = Buffer.from([1, 2, 3, 4]);
        for (const mimeType of ['audio/L16;rate=16000', 'audio/mpeg', undefined]) {
            const inlineData = { mimeType, data: bytes.toString('base64') };
            servers.pair.answerOutbound(provider({ [target]: [200, candidate({ inlineData })] }));
            const audio = await visitor.same(request, 200);
            if (mimeType?.includes('L16')) {
                expect(audio.headers['content-type']).toEqual(['audio/wav']);
                expect(audio.raw.body.readUInt32LE(24)).toBe(16000);
                expect(audio.raw.body.subarray(44)).toEqual(bytes);
            } else {
                expect(audio.raw.body).toEqual(bytes);
            }
        }
        const [speech] = await servers.pair.sameOutbound();
        expect(speech.headers.authorization).toBe('Bearer proxy-key');
        expect(speech.body.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName).toBe(voice);
    });

    test('a speech error keeps the provider status and message', async () => {
        const visitor = await servers.open();
        const request = { path: '/api/google/generate-native-tts', json: { ...proxy, model: 'tts', text: 'Hello' } };
        const target = 'POST /v1beta/models/tts:generateContent';
        servers.pair.answerOutbound(provider({ [target]: [429, { error: { message: 'Busy' } }] }));
        expect((await visitor.same(request, 429)).json).toEqual({ error: 'Busy' });
        servers.pair.answerOutbound(provider({ [target]: [200, candidate({})] }));
        await visitor.same(request, 500);
        servers.pair.answerOutbound(provider({ [target]: (_, response) => void response.end('bad JSON') }));
        await visitor.same(request, 500);
    });

    test('a Vertex image uses the project and seed, while Studio omits the seed', async () => {
        const visitor = await servers.open();
        await visitor.same({ path: '/api/secrets/write', json: { key: 'api_key_vertexai', value: 'vertex-key' } }, 200);
        const path = '/api/google/generate-image';
        const prompt = { prompt: 'A cat', seed: 0, negative_prompt: 'rain', enhance: true, aspect_ratio: '4:3' };
        const vertex = { ...prompt, api: 'vertexai', vertexai_region: 'global', vertexai_express_project_id: 'demo' };
        const target =
            'POST /v1/projects/demo/locations/global/publishers/google/models/imagen-3.0-generate-002:predict';
        const studio = 'POST /v1beta/models/imagen-3.0-generate-002:predict';
        const picture = { predictions: [{ bytesBase64Encoded: 'AQI=' }] };
        servers.pair.answerOutbound(provider({ [target]: [200, picture], [studio]: [200, picture] }));
        expect((await visitor.same({ path, json: vertex }, 200)).json).toEqual({ image: 'AQI=' });
        await visitor.same({ path, json: { ...prompt, ...proxy } }, 200);
        const [project, direct] = await servers.pair.sameOutbound();
        expect(project.headers['x-goog-api-key']).toBe('vertex-key');
        expect(project.body.parameters).toMatchObject({ seed: 0, negativePrompt: 'rain', enhancePrompt: true });
        expect(direct.body.parameters).not.toHaveProperty('seed');

        servers.pair.answerOutbound(provider({ [target]: [200, {}] }));
        await visitor.same({ path, json: vertex }, 500);
        await visitor.same({ path, json: { ...vertex, vertexai_auth_mode: 'full' } }, 500);
    });

    test('Studio polls the job and downloads the finished video', async () => {
        const visitor = await servers.open();
        const sample = { video: { uri: 'https://video.example/clip' } };
        const response = { generateVideoResponse: { generatedSamples: [sample] } };
        servers.pair.answerOutbound(
            provider({
                [studioJob]: [200, { name: 'operations/job' }],
                'GET /v1beta/operations/job': [200, { done: true, response }],
                'GET /clip': (_, reply) => void reply.end(Buffer.from([1, 2])),
            }),
        );
        expect((await visitor.same(video, 200)).json).toEqual({ video: 'AQI=' });
        expect(await servers.pair.sameOutbound()).toMatchObject([
            { body: { parameters: { seed: 0, durationSeconds: 4 } } },
            { method: 'GET', url: 'https://proxy.example/v1beta/operations/job' },
            { method: 'GET', url: sample.video.uri },
        ]);
        servers.pair.answerOutbound(provider({ [studioJob]: [200, {}] }));
        await visitor.same(video, 500);
    });

    test('Vertex returns the video bytes in the poll response', async () => {
        const visitor = await servers.open();
        const target = 'POST /v1/publishers/google/models/veo';
        const response = { videos: [{ bytesBase64Encoded: 'AwQ=' }] };
        servers.pair.answerOutbound(
            provider({
                [target + ':predictLongRunning']: [200, { name: 'jobs/1' }],
                [target + ':fetchPredictOperation']: [200, { done: true, response }],
            }),
        );
        const json = { ...video.json, model: 'veo', api: 'vertexai' };
        expect((await visitor.same({ path: video.path, json }, 200)).json).toEqual({ video: 'AwQ=' });
        expect(await servers.pair.sameOutbound()).toMatchObject([
            { body: { parameters: { durationSeconds: 5 } } },
            { method: 'POST', body: { operationName: 'jobs/1' } },
        ]);
    });

    test('leaving before the video job is named stops the first poll', async () => {
        const visitor = await servers.open();
        servers.pair.answerOutbound(async (_, response, mock) => {
            await mock.released;
            response.end(JSON.stringify({ name: 'operations/job' }));
        });
        try {
            const reply = await visitor.same(({ outbound }) => {
                const controller = new AbortController();
                void outbound.asked().then(() => controller.abort());
                return { ...video, leave: controller.signal };
            });
            expect(reply.left).toBe(true);
            await visitor.same({ method: 'POST', path: '/api/ping' }, 204);
        } finally {
            servers.pair.eachSide(({ outbound }) => outbound.release());
        }
        // Wait until both servers have acted on the disconnect before counting requests.
        await vi.waitFor(
            () =>
                servers.pair.eachSide(({ server }) =>
                    expect(server.readOutput()).toContain('video generation aborted by client'),
                ),
            { timeout: 5000 },
        );
        expect(await servers.pair.sameOutbound()).toMatchObject([{ method: 'POST', state: 'answered' }]);
    });
});
