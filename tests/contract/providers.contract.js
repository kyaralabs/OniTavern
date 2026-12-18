/**
 * What the routes of each file of a provider do: what they ask of the provider, which is the mock of
 * `util/outbound.js`, and what they make of its answer. The cases are written for one file of routes, before the
 * file moves from Express to Hono. `outbound.contract.js` holds the cases about the connection itself.
 */
import { describe, expect, test } from 'vitest';

import { usePair } from './util/pair.js';

/**
 * @param {Record<string, [number, unknown] | import('./util/outbound.js').OutboundAnswer>} table What the provider
 * answers for each method and path: a status and a value sent as JSON, or a function that answers. A path that is
 * not in the table gets a 404.
 * @returns {import('./util/outbound.js').OutboundAnswer}
 */
function provider(table) {
    return (request, response, mock) => {
        const answer = table[`${request.method} ${new URL(request.url).pathname}`] ?? [404, { error: 'No.' }];
        if (typeof answer === 'function') {
            return answer(request, response, mock);
        }
        response.writeHead(answer[0], { 'content-type': 'application/json' });
        response.end(JSON.stringify(answer[1]));
    };
}

describe('speech: the voices of Pollinations and of ElevenLabs', () => {
    const servers = usePair();
    /** What both servers asked the provider, as lines. */
    const asked = async () =>
        (await servers.pair.sameOutbound()).map((request) => `${request.method} ${request.url} ${request.state}`);
    /** @type {(visitor: Awaited<ReturnType<typeof servers.open>>) => Promise<void>} */
    const giveKeys = async (visitor) => {
        for (const key of ['api_key_elevenlabs', 'api_key_pollinations']) {
            await visitor.same({ path: '/api/secrets/write', json: { key, value: `secret of ${key}` } }, 200);
        }
    };
    const MP3 = Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0xff, 0xfb, 0x90, 0x00, 0x80, 0xfe]);
    /** A sound that is text, so that the form it is sent in can be read. */
    const WAV = Buffer.from('RIFF0000WAVEfmt a sound');

    test('without a key, the provider is not asked', async () => {
        const visitor = await servers.open();
        for (const route of ['voices', 'voice-settings', 'synthesize', 'history', 'history-audio', 'voices/add']) {
            await visitor.same({ path: `/api/speech/elevenlabs/${route}`, json: { voiceId: 'v', request: {} } }, 400);
        }
        await visitor.same({ path: '/api/speech/elevenlabs/recognize', form: new FormData() }, 400);
        await visitor.same({ path: '/api/speech/pollinations/generate', json: { text: 'Hi' } }, 400);
        expect(await asked()).toEqual([]);
    });

    test('Pollinations: the voices of a model', async () => {
        const visitor = await servers.open();
        const models = [
            { name: 'openai/gpt-audio-mini', aliases: ['openai-audio'], voices: ['alloy', 'nova'] },
            { name: 'plain', voices: ['one'] },
            { name: 'mute' },
        ];
        servers.pair.answerOutbound(provider({ 'GET /text/models': [200, models] }));
        const voices = '/api/speech/pollinations/voices';
        expect((await visitor.same({ path: voices, json: {} }, 200)).json).toEqual(['alloy', 'nova']);
        expect((await visitor.same({ path: voices, json: { model: 'plain' } }, 200)).json).toEqual(['one']);
        await visitor.same({ path: voices, json: { model: 'mute' } }, 500);
        await visitor.same({ path: voices, json: { model: 'no such model' } }, 500);
        expect(await asked()).toEqual(Array(4).fill('GET https://gen.pollinations.ai/text/models answered'));

        servers.pair.answerOutbound(provider({ 'GET /text/models': [200, { models }] }));
        await visitor.same({ path: voices, json: {} }, 500);
        servers.pair.answerOutbound(provider({ 'GET /text/models': [503, []] }));
        await visitor.same({ path: voices, json: {} }, 500);
        servers.pair.answerOutbound((request, response) => void response.end('<html>'));
        await visitor.same({ path: voices, json: {} }, 500);
    });

    test('Pollinations: a text is said', async () => {
        const visitor = await servers.open();
        await giveKeys(visitor);
        const generate = { path: '/api/speech/pollinations/generate', json: { text: 'Hi', voice: 'nova' } };
        /** @type {(message: unknown) => void} */
        const answerWith = (message) =>
            servers.pair.answerOutbound(provider({ 'POST /v1/chat/completions': [200, { choices: [{ message }] }] }));
        /** What both servers asked, without the seed, which each makes up, and the length that follows from it. */
        const askedWithoutSeed = () =>
            servers.pair.sameOutbound((requests) =>
                requests.map((request) => ({
                    ...request,
                    headers: { ...request.headers, 'content-length': '' },
                    body: { ...request.body, seed: 0 },
                })),
            );

        answerWith({ audio: { data: MP3.toString('base64') } });
        const said = await visitor.same(generate, 200);
        expect(said.raw.body).toEqual(MP3);
        expect(said.headers['content-type']).toEqual(['audio/mpeg']);
        expect(await askedWithoutSeed()).toMatchObject([
            {
                url: 'https://gen.pollinations.ai/v1/chat/completions',
                headers: { authorization: 'Bearer secret of api_key_pollinations' },
                body: { model: 'openai-audio', audio: { format: 'mp3', voice: 'nova' } },
            },
        ]);

        answerWith({ content: 'No sound.' });
        await visitor.same(generate, 500);
        servers.pair.answerOutbound(provider({ 'POST /v1/chat/completions': [402, { error: 'Pay.' }] }));
        await visitor.same(generate, 500);
        await askedWithoutSeed();
    });

    test('ElevenLabs: what the provider says in JSON is passed on', async () => {
        const visitor = await servers.open();
        await giveKeys(visitor);
        const routes = {
            voices: 'GET /v1/voices',
            'voice-settings': 'GET /v1/voices/settings/default',
            history: 'GET /v1/history',
        };
        for (const [route, asks] of Object.entries(routes)) {
            const path = `/api/speech/elevenlabs/${route}`;
            // An object, and what is JSON without being one.
            for (const value of [{ voices: [{ voice_id: 'v1', name: 'Zoë ☂' }], n: 1.5 }, [], 'a text', null, 7]) {
                servers.pair.answerOutbound(provider({ [asks]: [200, value] }));
                const answer = await visitor.same({ path, json: {} }, 200);
                expect(JSON.parse(answer.raw.body?.toString() ?? '')).toEqual(value);
                expect(answer.headers['content-type']).toEqual(['application/json; charset=utf-8']);
            }
            servers.pair.answerOutbound(provider({ [asks]: [401, { detail: 'No.' }] }));
            await visitor.same({ path, json: {} }, 500);
            servers.pair.answerOutbound((request, response) => void response.end('<html>'));
            await visitor.same({ path, json: {} }, 500);
            servers.pair.answerOutbound((request, response) => void response.destroy());
            await visitor.same({ path, json: {} }, 500);
            const lines = await asked();
            expect(lines).toHaveLength(8);
            expect(lines[0]).toBe(`GET https://api.elevenlabs.io${asks.split(' ')[1]} answered`);
        }
    });

    test.for([
        ['synthesize', { voiceId: 'v1', request: { text: 'Hi', model_id: 'm1' } }, 'POST /v1/text-to-speech/v1'],
        ['history-audio', { historyItemId: 'h1' }, 'GET /v1/history/h1/audio'],
    ])('ElevenLabs: the sound of %s comes as the provider sends it', async ([route, json, asks]) => {
        const visitor = await servers.open();
        await giveKeys(visitor);
        const request = { path: `/api/speech/elevenlabs/${route}`, json };
        const parts = [MP3.subarray(0, 5), MP3.subarray(5)];

        // The second part is sent once the visitor has the first.
        servers.pair.answerOutbound(
            provider({
                [String(asks)]: async (asked, response, mock) => {
                    response.writeHead(200, { 'content-type': 'audio/x-of-the-provider', 'x-provider': 'a header' });
                    response.write(parts[0]);
                    await mock.released;
                    response.end(parts[1]);
                },
            }),
        );
        const sound = await visitor.same(
            (side) => ({ ...request, timeoutMs: 5_000, onData: () => side.outbound.release() }),
            200,
        );
        expect(sound.raw.body).toEqual(MP3);
        expect(sound.headers['content-type']).toEqual(['audio/mpeg']);
        await visitor.same(
            (side) => ({
                ...request,
                headers: { 'accept-encoding': 'gzip, br' },
                timeoutMs: 5_000,
                onData: () => side.outbound.release(),
            }),
            200,
        );
        expect((await servers.pair.sameOutbound())[0]).toMatchObject({
            url: `https://api.elevenlabs.io${String(asks).split(' ')[1]}`,
            headers: { 'xi-api-key': 'secret of api_key_elevenlabs' },
            state: 'answered',
        });

        // The visitor leaves after the first part: the server stops asking the provider.
        servers.pair.answerOutbound(
            provider({
                [String(asks)]: (asked, response) => {
                    response.writeHead(200, { 'content-type': 'audio/mpeg' });
                    response.write(parts[0]);
                },
            }),
        );
        const left = await visitor.same(() => {
            const leaving = new AbortController();
            return { ...request, timeoutMs: 5_000, onData: () => leaving.abort(), leave: leaving.signal };
        }, 200);
        expect(left.left).toBe(true);
        expect((await servers.pair.sameOutbound()).map((asked) => asked.state)).toEqual(['dropped']);

        // The provider closes in the middle: the server cuts its answer too.
        servers.pair.answerOutbound(
            provider({
                [String(asks)]: async (asked, response, mock) => {
                    response.writeHead(200, { 'content-type': 'audio/mpeg' });
                    response.write(parts[0]);
                    await mock.released;
                    response.destroy();
                },
            }),
        );
        const cut = await visitor.same((side) => ({
            ...request,
            timeoutMs: 1_500,
            onData: () => side.outbound.release(),
        }));
        expect(cut.failed).toBe('ECONNRESET');

        servers.pair.answerOutbound(provider({ [String(asks)]: [402, { detail: 'Pay.' }] }));
        await visitor.same(request, 500);
        await visitor.same({ ...request, json: {} }, 400);
    });

    test('ElevenLabs: a voice is added from sounds', async () => {
        const visitor = await servers.open();
        await giveKeys(visitor);
        const add = '/api/speech/elevenlabs/voices/add';
        const sound = `data:audio/wav;base64,${WAV.toString('base64')}`;
        servers.pair.answerOutbound(provider({ 'POST /v1/voices/add': [200, { voice_id: 'new' }] }));

        const json = { name: 'Zoë', description: 'A voice', labels: '{"a":"b"}', files: [sound, 'no sound', sound] };
        expect((await visitor.same({ path: add, json }, 200)).json).toEqual({ voice_id: 'new' });
        await visitor.same({ path: add, json: {} }, 200);
        const [first] = await servers.pair.sameOutbound();
        expect(first.headers['content-type']).toBe('multipart/form-data; boundary=<boundary>');
        expect(first.body).toContain('name="files"; filename="audio.wav"');

        servers.pair.answerOutbound(provider({ 'POST /v1/voices/add': [422, { detail: 'No.' }] }));
        await visitor.same({ path: add, json }, 500);
    });

    test('ElevenLabs: a sound is written down', async () => {
        const visitor = await servers.open();
        await giveKeys(visitor);
        const recognize = '/api/speech/elevenlabs/recognize';
        /** @type {() => FormData} */
        const sound = () => {
            const form = new FormData();
            form.set('model', 'scribe_v1');
            form.set('avatar', new Blob([WAV]), 'sound.wav');
            return form;
        };

        servers.pair.answerOutbound(provider({ 'POST /v1/speech-to-text': [200, { text: 'Hi' }] }));
        expect((await visitor.same({ path: recognize, form: sound() }, 200)).json).toEqual({ text: 'Hi' });
        const [first] = await servers.pair.sameOutbound();
        expect(first.body).toContain('name="model_id"\r\n\r\nscribe_v1');
        expect(first.body).toContain(WAV.toString());
        // The sound that was uploaded is removed.
        await servers.pair.sameData();

        const noSound = new FormData();
        noSound.set('model', 'scribe_v1');
        await visitor.same({ path: recognize, form: noSound }, 400);
        await visitor.same({ path: recognize, json: { model: 'scribe_v1' } }, 400);
        servers.pair.answerOutbound(provider({ 'POST /v1/speech-to-text': [500, { detail: 'No.' }] }));
        await visitor.same({ path: recognize, form: sound() }, 500);
    });

    // Requests that ask the provider nothing, so that the server which has the route asks as little as the other.
    test('a doubled slash after the name of the provider reaches no route', async () => {
        const visitor = await servers.open();
        await visitor.same({ path: '/api/speech//elevenlabs/recognize', json: {} }, 400);
        await visitor.same({ path: '/api/speech/elevenlabs//recognize', json: {} }, 404);
        await visitor.same({ path: '/api/speech/elevenlabs//history-audio', json: {} }, 404);
    });
});
