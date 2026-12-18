import { describe, expect, test } from 'vitest';

import { provider } from '../util/outbound.js';
import { usePair } from '../util/pair.js';

describe('minimax: a text is said by MiniMax', () => {
    const servers = usePair();
    /** What both servers asked the provider, as lines. */
    const asked = async () =>
        (await servers.pair.sameOutbound()).map((request) => `${request.method} ${request.url} ${request.state}`);
    /** @type {(visitor: Awaited<ReturnType<typeof servers.open>>) => Promise<unknown>} */
    const giveKey = (visitor) =>
        visitor.same({ path: '/api/secrets/write', json: { key: 'api_key_minimax', value: 'secret of minimax' } }, 200);
    const path = '/api/minimax/generate-voice';
    const SAY = 'POST /v1/t2a_v2';
    const SOUND = Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0xff, 0xfb, 0x90, 0x00, 0x80, 0xfe]);
    /** @type {(data: unknown) => void} */
    const answerWith = (data) =>
        servers.pair.answerOutbound(provider({ [SAY]: [200, { data, base_resp: { status_code: 0 } }] }));

    test('without a text, a voice or a key, the provider is not asked', async () => {
        const visitor = await servers.open();
        const json = { text: 'Zoë ☂', voiceId: 'v1' };
        const refused = await visitor.same({ path, json }, 400);
        expect(refused.json).toEqual({ error: 'Missing required parameters: text, voiceId, and apiKey are required' });
        await giveKey(visitor);
        await visitor.same({ path, json: { ...json, text: '' } }, 400);
        await visitor.same({ path, json: { text: 'Hi' } }, 400);
        await visitor.same({ path, json: {} }, 400);
        expect(await asked()).toEqual([]);
    });

    test('the sound comes from the hex the provider sends, with the type of its format', async () => {
        const visitor = await servers.open();
        await giveKey(visitor);

        answerWith({ audio: SOUND.toString('hex') });
        const said = await visitor.same({ path, json: { text: 'Zoë ☂', voiceId: 'v1' } }, 200);
        expect(said.raw.body).toEqual(SOUND);
        expect(said.headers['content-type']).toEqual(['audio/mpeg']);
        expect(said.headers['content-length']).toEqual([String(SOUND.length)]);
        expect(await servers.pair.sameOutbound()).toMatchObject([
            {
                method: 'POST',
                url: 'https://api.minimax.io/v1/t2a_v2',
                headers: {
                    authorization: 'Bearer secret of minimax',
                    'content-type': 'application/json',
                    'mm-api-source': 'SillyTavern-TTS',
                },
                body: {
                    model: 'speech-02-hd',
                    text: 'Zoë ☂',
                    stream: false,
                    voice_setting: { voice_id: 'v1', speed: 1, vol: 1, pitch: 1 },
                    audio_setting: { sample_rate: 32000, bitrate: 128000, format: 'mp3', channel: 1 },
                },
                state: 'answered',
            },
        ]);

        // Every field the visitor gives, numbers as texts, and a hex with a prefix, spaces and an odd length.
        const json = {
            text: 'Hi',
            voiceId: 'v2',
            apiHost: 'https://api.minimaxi.test',
            model: 'speech-02-turbo',
            speed: '1.5',
            volume: '2',
            pitch: '-1',
            audioSampleRate: '24000',
            bitrate: '64000',
            language: 'French',
        };
        for (const [format, type] of [
            ['wav', 'audio/wav'],
            ['pcm', 'audio/pcm'],
            ['flac', 'audio/flac'],
            ['aac', 'audio/aac'],
            ['ogg', 'audio/mpeg'],
        ]) {
            answerWith({ audio: `0x${SOUND.toString('hex').slice(1).replace(/(..)/g, '$1 ')}` });
            const sound = await visitor.same({ path, json: { ...json, format } }, 200);
            expect(sound.raw.body).toEqual(Buffer.from(`0${SOUND.toString('hex').slice(1)}`, 'hex'));
            expect(sound.headers['content-type']).toEqual([type]);
        }
        const requests = await servers.pair.sameOutbound();
        expect(requests).toHaveLength(5);
        expect(requests[0]).toMatchObject({
            url: 'https://api.minimaxi.test/v1/t2a_v2',
            body: {
                model: 'speech-02-turbo',
                text: 'Hi',
                voice_setting: { voice_id: 'v2', speed: 1.5, vol: 2, pitch: -1 },
                audio_setting: { sample_rate: 24000, bitrate: 64000, format: 'wav', channel: 1 },
                lang: 'French',
            },
        });
    });

    test('a hex that is not one, or holds no sound, is refused', async () => {
        const visitor = await servers.open();
        await giveKey(visitor);
        const json = { text: 'Hi', voiceId: 'v1' };
        for (const audio of ['not hex', '0x', '  ', 7, ['ab']]) {
            answerWith({ audio });
            await visitor.same({ path, json }, 500);
        }
        // An empty text is no sound, and no address either.
        answerWith({ audio: '' });
        await visitor.same({ path, json }, 500);
        expect(await asked()).toHaveLength(6);
    });

    test('the sound comes from the address the provider gives', async () => {
        const visitor = await servers.open();
        await giveKey(visitor);
        const json = { text: 'Hi', voiceId: 'v1', format: 'flac' };
        const url = 'https://cdn.minimax.test/audio/one.flac?sign=a';
        /** @type {(sound: [number, unknown] | import('../util/outbound.js').OutboundAnswer) => void} */
        const soundAt = (sound) =>
            servers.pair.answerOutbound(
                provider({
                    [SAY]: [200, { data: { url }, base_resp: { status_code: 0 } }],
                    'GET /audio/one.flac': sound,
                }),
            );

        soundAt((request, response) => {
            response.writeHead(200, { 'content-type': 'application/octet-stream' });
            response.end(SOUND);
        });
        const sound = await visitor.same({ path, json }, 200);
        expect(sound.raw.body).toEqual(SOUND);
        expect(sound.headers['content-type']).toEqual(['audio/flac']);
        expect(sound.headers['content-length']).toEqual([String(SOUND.length)]);
        expect(await asked()).toEqual(['POST https://api.minimax.io/v1/t2a_v2 answered', `GET ${url} answered`]);

        soundAt([403, { error: 'No.' }]);
        expect((await visitor.same({ path, json }, 500)).json).toEqual({
            error: 'Failed to fetch audio from URL: 403',
        });
        soundAt((request, response) => void response.destroy());
        await visitor.same({ path, json }, 500);
        expect(await asked()).toHaveLength(4);
    });

    test('what the provider says of a failure is passed on', async () => {
        const visitor = await servers.open();
        await giveKey(visitor);
        const json = { text: 'Hi', voiceId: 'v1' };
        /** @type {(status: number, body: string, type?: string) => void} */
        const answer = (status, body, type = 'application/json') =>
            servers.pair.answerOutbound(
                provider({
                    [SAY]: (request, response) => {
                        response.writeHead(status, { 'content-type': type });
                        response.end(body);
                    },
                }),
            );
        const failures = [
            [401, { base_resp: { status_code: 1004, status_msg: 'auth' } }],
            [400, { base_resp: { status_code: 2013, status_msg: 'Bad voice.' } }],
            [400, { base_resp: { status_code: 0 }, error: { message: 'An error.' } }],
            [429, { message: 'Slow down.' }],
            [422, { detail: 'A detail.' }],
            [503, {}],
        ];
        for (const [status, body] of failures) {
            answer(Number(status), JSON.stringify(body));
            await visitor.same({ path, json }, 500);
        }
        answer(502, 'Bad gateway.', 'text/plain');
        await visitor.same({ path, json }, 500);
        answer(502, 'x'.repeat(501), 'text/html');
        await visitor.same({ path, json }, 500);
        answer(500, '', 'text/plain');
        await visitor.same({ path, json }, 500);

        // A success that is not one.
        answer(200, '<html>', 'text/html');
        await visitor.same({ path, json }, 500);
        for (const body of [
            { base_resp: { status_code: 1004, status_msg: 'auth' } },
            { base_resp: { status_code: 1002, status_msg: 'Rate limited.' }, data: { audio: 'ab' } },
            { base_resp: { status_code: 0, status_msg: 'success' } },
            { data: {}, error: { message: 'An error.' } },
            { data: null },
        ]) {
            answer(200, JSON.stringify(body));
            const refused = await visitor.same({ path, json }, 500);
            expect(refused.json).toHaveProperty('error');
        }
        servers.pair.answerOutbound((request, response) => void response.destroy());
        expect((await visitor.same({ path, json }, 500)).json).toEqual({ error: 'Internal server error' });
        expect(await asked()).toHaveLength(16);
    });
});
