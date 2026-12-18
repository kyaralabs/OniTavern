import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, test } from 'vitest';

import { provider } from '../util/outbound.js';
import { usePair } from '../util/pair.js';

describe('volcengine: a text said by Volcengine TTS', () => {
    const servers = usePair();
    const generate = '/api/volcengine/generate-voice';
    const DEFAULT = 'https://openspeech.bytedance.com/api/v3/tts/unidirectional';
    const asks = 'POST /api/v3/tts/unidirectional';
    const json = { resource_id: 'seed-tts-1.0', text: 'Tom & "Zoë" ☂', voice_speaker: 'zh_female_a', speed: '10' };
    /** Sounds that are no text, so that their bytes are compared. */
    const SOUNDS = [Buffer.from([0x49, 0x44, 0x33, 0x04, 0xff]), Buffer.from([0xfb, 0x90, 0x00]), Buffer.from([0xfe])];

    /** What both servers asked the provider, as lines. */
    const asked = async () =>
        (await servers.pair.sameOutbound()).map((request) => `${request.method} ${request.url} ${request.state}`);
    /** @type {(visitor: Awaited<ReturnType<typeof servers.open>>, keys?: string[]) => Promise<void>} */
    const giveKeys = async (visitor, keys = ['volcengine_app_id', 'volcengine_access_key']) => {
        for (const key of keys) {
            await visitor.same({ path: '/api/secrets/write', json: { key, value: `secret of ${key}` } }, 200);
        }
    };
    /**
     * A provider that sends its answer part by part, each part on its own.
     * @type {(parts: (string | Buffer)[], status?: number, headers?: Record<string, string>) => import('../util/outbound.js').OutboundAnswer}
     */
    const stream =
        (parts, status = 200, headers = {}) =>
        async (request, response) => {
            response.writeHead(status, { 'content-type': 'application/json', ...headers });
            for (const part of parts) {
                response.write(part);
                await delay(20);
            }
            response.end();
        };
    /** @type {(data: Buffer, code?: number) => string} */
    const line = (data, code = 20000000) => JSON.stringify({ code, message: 'OK', data: data.toString('base64') });

    test('without both keys, the provider is not asked', async () => {
        const visitor = await servers.open();
        await visitor.same({ path: generate, json }, 403);
        await giveKeys(visitor, ['volcengine_app_id']);
        await visitor.same({ path: generate, json }, 403);
        expect(await asked()).toEqual([]);
    });

    test('a text, a voice and a resource are needed', async () => {
        const visitor = await servers.open();
        await giveKeys(visitor);
        for (const missing of ['resource_id', 'text', 'voice_speaker']) {
            await visitor.same({ path: generate, json: { ...json, [missing]: '' } }, 400);
        }
        await visitor.same({ path: generate, json: {} }, 400);
        expect(await asked()).toEqual([]);
    });

    test('a text is said', async () => {
        const visitor = await servers.open();
        await giveKeys(visitor);

        // Lines that come in parts, an empty line, a status line without sound, and a last line with no end.
        const lines = [line(SOUNDS[0], 0), '', JSON.stringify({ code: 0, message: 'started' }), line(SOUNDS[1])];
        const text = lines.join('\n') + '\n' + line(SOUNDS[2]);
        const cut = [7, text.length - 30, text.length - 3];
        const parts = [
            text.slice(0, cut[0]),
            text.slice(cut[0], cut[1]),
            text.slice(cut[1], cut[2]),
            text.slice(cut[2]),
        ];
        servers.pair.answerOutbound(provider({ [asks]: stream(parts) }));
        const said = await visitor.same({ path: generate, json }, 200);
        expect(said.raw.body).toEqual(Buffer.concat(SOUNDS));
        expect(said.headers['content-type']).toEqual(['audio/mpeg']);

        const [request] = await servers.pair.sameOutbound();
        expect(request).toMatchObject({
            method: 'POST',
            url: DEFAULT,
            headers: {
                'x-api-app-id': 'secret of volcengine_app_id',
                'x-api-access-key': 'secret of volcengine_access_key',
                'x-api-resource-id': 'seed-tts-1.0',
                'content-type': 'application/json',
            },
            body: {
                req_params: {
                    text: 'Tom & "Zoë" ☂',
                    speaker: 'zh_female_a',
                    audio_params: { format: 'mp3', speech_rate: 10 },
                },
            },
            state: 'answered',
        });
        expect(JSON.parse(request.body.req_params.additions)).toEqual({
            mute_cut_threshold: '400',
            mute_cut_remain_ms: '1',
            explicit_language: 'crosslingual',
            enable_language_detector: true,
            disable_markdown_filter: true,
            cache_config: { use_cache: true, text_type: 1 },
        });
    });

    test('the address, the speed and values that are no text', async () => {
        const visitor = await servers.open();
        await giveKeys(visitor);
        servers.pair.answerOutbound((request, response) => void response.end(line(SOUNDS[0]) + '\n'));

        const endpoint = 'http://tts.example.test:8080/my/tts?x=1';
        await visitor.same({ path: generate, json: { ...json, provider_endpoint: endpoint, speed: undefined } }, 200);
        await visitor.same({ path: generate, json: { ...json, speed: -5 } }, 200);
        await visitor.same({ path: generate, json: { ...json, speed: '2.7x' } }, 200);
        await visitor.same({ path: generate, json: { ...json, speed: 'fast' } }, 200);
        await visitor.same({ path: generate, json: { ...json, text: 42, voice_speaker: 7, resource_id: 3 } }, 200);
        const form = new URLSearchParams({ ...json, provider_endpoint: '' }).toString();
        const headers = { 'content-type': 'application/x-www-form-urlencoded' };
        await visitor.same({ path: generate, body: form, headers }, 200);

        const requests = await servers.pair.sameOutbound();
        expect(requests.map((request) => request.url)).toEqual([endpoint, ...Array(5).fill(DEFAULT)]);
        expect(requests.map((request) => request.body.req_params.audio_params.speech_rate)).toEqual([
            0,
            -5,
            2,
            null,
            10,
            10,
        ]);
        expect(requests[4]).toMatchObject({
            headers: { 'x-api-resource-id': '3' },
            body: { req_params: { text: 42, speaker: 7 } },
        });

        // An address that is none.
        await visitor.same({ path: generate, json: { ...json, provider_endpoint: 'not an address' } }, 500);
        expect(await asked()).toEqual([]);
    });

    test('an answer without sound', async () => {
        const visitor = await servers.open();
        await giveKeys(visitor);
        servers.pair.answerOutbound((request, response) => void response.end());
        const empty = await visitor.same({ path: generate, json }, 200);
        expect(empty.raw.body?.length).toBe(0);
        expect(empty.headers['content-type']).toEqual(['audio/mpeg']);

        // A line that cannot be read in the middle is passed over.
        servers.pair.answerOutbound(provider({ [asks]: stream([`{"code": 0,\n${line(SOUNDS[1])}\n`]) }));
        const skipped = await visitor.same({ path: generate, json }, 200);
        expect(skipped.raw.body).toEqual(SOUNDS[1]);
        servers.pair.answerOutbound(provider({ [asks]: stream([`{"code": 0, "data": 5}\n`, line(SOUNDS[2])]) }));
        expect((await visitor.same({ path: generate, json }, 200)).raw.body).toEqual(SOUNDS[2]);
        expect(await asked()).toHaveLength(3);
    });

    test('the provider refuses', async () => {
        const visitor = await servers.open();
        await giveKeys(visitor);

        servers.pair.answerOutbound(
            provider({
                [asks]: (request, response) => {
                    response.writeHead(429, 'Quota Gone', { 'x-tt-logid': 'log-123', 'content-type': 'text/plain' });
                    response.end('No.');
                },
            }),
        );
        const refused = await visitor.same({ path: generate, json }, 500);
        expect(refused.text).toBe('TTS Generation Failed: Quota Gone');
        expect(refused.headers['x-tt-logid']).toEqual(['log-123']);
        expect(refused.headers['content-type']).toEqual(['text/html; charset=utf-8']);

        servers.pair.answerOutbound(provider({ [asks]: [503, { error: 'Down.' }] }));
        const down = await visitor.same({ path: generate, json }, 500);
        expect(down.text).toBe('TTS Generation Failed: Service Unavailable');
        expect(down.headers['x-tt-logid']).toEqual(['']);
        expect(await asked()).toHaveLength(2);
    });

    test('the provider fails in its answer', async () => {
        const visitor = await servers.open();
        await giveKeys(visitor);
        /** @type {(answer: import('../util/outbound.js').OutboundAnswer) => Promise<string>} */
        const failure = async (answer) => {
            servers.pair.answerOutbound(provider({ [asks]: answer }));
            const answered = await visitor.same({ path: generate, json }, 500);
            expect(answered.headers['content-type']).toEqual(['text/html; charset=utf-8']);
            return answered.text;
        };

        const failed = JSON.stringify({ code: 45000000, message: 'quota exceeded' });
        expect(await failure(stream([line(SOUNDS[0]) + '\n', failed + '\n', line(SOUNDS[1]) + '\n']))).toBe(
            'TTS Generation Failed: Volcengine TTS stream line code 45000000, quota exceeded',
        );
        expect(await failure(stream([line(SOUNDS[0]) + '\n' + failed]))).toBe(
            'TTS Generation Failed: Volcengine TTS stream line code 45000000, quota exceeded',
        );
        expect(await failure(stream([JSON.stringify({ data: SOUNDS[0].toString('base64') })]))).toBe(
            'TTS Generation Failed: Volcengine TTS stream line code undefined, undefined',
        );
        expect(await failure(stream([line(SOUNDS[0]) + '\n{"code": 0,']))).toMatch(
            /^TTS Generation Failed: Error parsing final Volcengine TTS stream line: SyntaxError: /,
        );
        expect(await failure(stream(['{"code": 0, "data": 5}']))).toMatch(
            /^TTS Generation Failed: Error parsing final Volcengine TTS stream line: TypeError/,
        );

        // The connection is cut, before the answer and in the middle of it.
        expect(await failure((request, response) => void response.destroy())).toMatch(
            /^TTS Generation Failed: FetchError: request to https:\/\/openspeech\.bytedance\.com\/.* failed/,
        );
        expect(
            await failure(async (request, response) => {
                response.writeHead(200, { 'content-type': 'application/json' });
                response.write(line(SOUNDS[0]) + '\n');
                await delay(20);
                response.destroy();
            }),
        ).toMatch(/^TTS Generation Failed: Error reading Volcengine TTS stream: /);
        expect(await asked()).toHaveLength(7);
    });
});
