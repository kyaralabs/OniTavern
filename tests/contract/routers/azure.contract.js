import { describe, expect, test } from 'vitest';

import { provider } from '../util/outbound.js';
import { usePair } from '../util/pair.js';

describe('azure: the voices of Azure TTS and what they say', () => {
    const servers = usePair();
    /** What both servers asked the provider, as lines. */
    const asked = async () =>
        (await servers.pair.sameOutbound()).map((request) => `${request.method} ${request.url} ${request.state}`);
    /** @type {(visitor: Awaited<ReturnType<typeof servers.open>>) => Promise<void>} */
    const giveKey = async (visitor) => {
        await visitor.same({ path: '/api/secrets/write', json: { key: 'api_key_azure_tts', value: 'a key' } }, 200);
    };
    /** @type {(fields: Record<string, string>) => { body: string, headers: Record<string, string> }} */
    const urlencoded = (fields) => ({
        body: new URLSearchParams(fields).toString(),
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
    });
    /** The start of an Ogg page, and bytes that are no text. */
    const OGG = Buffer.from([0x4f, 0x67, 0x67, 0x53, 0x00, 0x02, 0xff, 0xfe, 0x80, 0x00, 0x7f]);

    test('without a key, the provider is not asked', async () => {
        const visitor = await servers.open();
        await visitor.same({ path: '/api/azure/list', json: { region: 'westus' } }, 403);
        const json = { text: 'Hi', voice: 'en-US-JennyNeural', region: 'westus' };
        await visitor.same({ path: '/api/azure/generate', json }, 403);
        expect(await asked()).toEqual([]);
    });

    test('the voices of a region', async () => {
        const visitor = await servers.open();
        await giveKey(visitor);
        const list = '/api/azure/list';
        const asks = 'GET /cognitiveservices/voices/list';

        await visitor.same({ path: list, json: {} }, 400);
        await visitor.same({ path: list, json: { region: '' } }, 400);
        expect(await asked()).toEqual([]);

        // An object, and what is JSON without being one.
        const voices = [{ ShortName: 'en-US-JennyNeural', LocalName: 'Zoë ☂', Locale: 'en-US' }];
        for (const value of [voices, { voices }, 'a text', null, 7]) {
            servers.pair.answerOutbound(provider({ [asks]: [200, value] }));
            const answer = await visitor.same({ path: list, json: { region: 'westus' } }, 200);
            expect(JSON.parse(answer.raw.body?.toString() ?? '')).toEqual(value);
            expect(answer.headers['content-type']).toEqual(['application/json; charset=utf-8']);
        }
        const [first] = await servers.pair.sameOutbound();
        expect(first).toMatchObject({
            method: 'GET',
            url: 'https://westus.tts.speech.microsoft.com/cognitiveservices/voices/list',
            headers: { 'ocp-apim-subscription-key': 'a key' },
            state: 'answered',
        });

        // The region from a form.
        servers.pair.answerOutbound(provider({ [asks]: [200, voices] }));
        const form = await visitor.same({ path: list, ...urlencoded({ region: 'eastus' }) }, 200);
        expect(form.json).toEqual(voices);
        expect(await asked()).toEqual([
            'GET https://eastus.tts.speech.microsoft.com/cognitiveservices/voices/list answered',
        ]);

        servers.pair.answerOutbound(provider({ [asks]: [401, { error: 'No.' }] }));
        await visitor.same({ path: list, json: { region: 'westus' } }, 500);
        servers.pair.answerOutbound((request, response) => void response.end('<html>'));
        await visitor.same({ path: list, json: { region: 'westus' } }, 500);
        servers.pair.answerOutbound((request, response) => void response.destroy());
        await visitor.same({ path: list, json: { region: 'westus' } }, 500);
        expect(await asked()).toHaveLength(3);
    });

    test('a text is said', async () => {
        const visitor = await servers.open();
        await giveKey(visitor);
        const generate = '/api/azure/generate';
        const asks = 'POST /cognitiveservices/v1';
        const json = { text: 'Tom & <Jerry> say "Zoë"', voice: 'fr-FR-DeniseNeural', region: 'westeurope' };

        for (const missing of ['text', 'voice', 'region']) {
            await visitor.same({ path: generate, json: { ...json, [missing]: '' } }, 400);
        }
        expect(await asked()).toEqual([]);

        servers.pair.answerOutbound(
            provider({
                [asks]: (request, response) => {
                    response.writeHead(200, { 'content-type': 'audio/webm', 'x-provider': 'a header' });
                    response.end(OGG);
                },
            }),
        );
        const said = await visitor.same({ path: generate, json }, 200);
        expect(said.raw.body).toEqual(OGG);
        expect(said.headers['content-type']).toEqual(['audio/ogg']);
        expect(said.headers['x-provider']).toBeUndefined();
        expect(await servers.pair.sameOutbound()).toMatchObject([
            {
                method: 'POST',
                url: 'https://westeurope.tts.speech.microsoft.com/cognitiveservices/v1',
                headers: {
                    'ocp-apim-subscription-key': 'a key',
                    'content-type': 'application/ssml+xml',
                    'x-microsoft-outputformat': 'webm-24khz-16bit-mono-opus',
                },
                body:
                    "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='fr-FR'>" +
                    "<voice xml:lang='fr-FR' name='fr-FR-DeniseNeural'>Tom &amp; &lt;Jerry&gt; say \"Zoë\"</voice></speak>",
                state: 'answered',
            },
        ]);

        // Values that are no text, and a form.
        await visitor.same({ path: generate, json: { text: 42, voice: 7, region: 'westus' } }, 200);
        const form = urlencoded({ text: 'Hi', voice: 'en-US-JennyNeural', region: 'eastus' });
        await visitor.same({ path: generate, ...form }, 200);
        expect((await servers.pair.sameOutbound()).map((request) => request.body)).toEqual([
            "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='7'>" +
                "<voice xml:lang='7' name='7'>42</voice></speak>",
            "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'>" +
                "<voice xml:lang='en-US' name='en-US-JennyNeural'>Hi</voice></speak>",
        ]);

        // No sound.
        servers.pair.answerOutbound(provider({ [asks]: (request, response) => void response.end() }));
        const empty = await visitor.same({ path: generate, json }, 200);
        expect(empty.raw.body?.length).toBe(0);

        servers.pair.answerOutbound(provider({ [asks]: [429, { error: 'Slow down.' }] }));
        await visitor.same({ path: generate, json }, 500);
        servers.pair.answerOutbound((request, response) => void response.destroy());
        await visitor.same({ path: generate, json }, 500);
        expect(await asked()).toHaveLength(3);
    });
});
