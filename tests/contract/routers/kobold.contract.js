import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, test } from 'vitest';

import { formWithFile } from '../util/fixtures.js';
import { provider } from '../util/outbound.js';
import { usePair } from '../util/pair.js';

describe('KoboldCpp: embeddings and transcription', () => {
    const server = 'http://kobold.test:5001';
    const servers = usePair({
        config: { requestOverrides: [{ hosts: ['override.test:5001'], headers: { 'X-Override': 'from config' } }] },
    });
    const embed = '/api/backends/kobold/embed';
    const transcribe = '/api/backends/kobold/transcribe-audio';
    /** A WAV of two 16-bit samples, whose bytes are not text: a server that reads it as text sends other bytes. */
    const WAV = Buffer.concat([
        Buffer.from('RIFF'),
        Buffer.from([0x28, 0, 0, 0]),
        Buffer.from('WAVEfmt '),
        Buffer.from([0x10, 0, 0, 0, 1, 0, 1, 0, 0x40, 0x1f, 0, 0, 0x80, 0x3e, 0, 0, 2, 0, 0x10, 0]),
        Buffer.from('data'),
        Buffer.from([4, 0, 0, 0, 0x00, 0xff, 0x80, 0x7f]),
    ]);

    /** @returns {string[][]} The uploads that each server has left behind, reference first */
    const leftUploads = () => {
        /** @type {string[][]} */
        const left = [];
        servers.pair.eachSide((side) => {
            const folder = path.join(side.dataRoot, '_uploads');
            left.push(fs.existsSync(folder) ? fs.readdirSync(folder) : []);
        });
        return left;
    };

    test('embeddings come in the order of their index', async () => {
        const visitor = await servers.open();
        const data = [
            { index: 2, embedding: [0.2, -2] },
            [{ index: 0, embedding: [0, 1.5] }],
            { index: 1, embedding: [1, 'one'] },
        ];
        servers.pair.answerOutbound(provider({ 'POST /api/extra/embeddings': [200, { model: 'koboldcpp/e5', data }] }));
        const items = ['first', 'second ☂', 'third'];
        const answer = await visitor.same({ path: embed, json: { server, items } }, 200);
        expect(answer.json).toEqual({
            model: 'koboldcpp/e5',
            embeddings: [
                [0, 1.5],
                [1, 'one'],
                [0.2, -2],
            ],
        });
        expect(answer.headers['content-type']).toEqual(['application/json; charset=utf-8']);
        expect(await servers.pair.sameOutbound()).toMatchObject([
            {
                method: 'POST',
                url: 'http://kobold.test:5001/api/extra/embeddings',
                body: { input: items },
                state: 'answered',
            },
        ]);

        // No model, no items, and an answer that the provider marks as failed but that holds a list.
        servers.pair.answerOutbound(provider({ 'POST /api/extra/embeddings': [500, { data: [] }] }));
        expect((await visitor.same({ path: embed, json: { server: `${server}/v1?x=1` } }, 200)).json).toEqual({
            model: 'unknown',
            embeddings: [],
        });
        const [asked] = await servers.pair.sameOutbound();
        expect(asked.url).toBe('http://kobold.test:5001/api/extra/embeddings?x=1');
        expect(asked.body).toEqual({});
    });

    test('embeddings: the key and the headers of the config are sent', async () => {
        const visitor = await servers.open();
        await visitor.same(
            { path: '/api/secrets/write', json: { key: 'api_key_koboldcpp', value: 'kobold key' } },
            200,
        );
        servers.pair.answerOutbound(provider({ 'POST /api/extra/embeddings': [200, { data: [] }] }));
        await visitor.same({ path: embed, json: { server, items: ['a'] } }, 200);
        await visitor.same({ path: embed, json: { server: 'http://override.test:5001', items: ['a'] } }, 200);
        const [plain, overridden] = await servers.pair.sameOutbound();
        expect(plain.headers.authorization).toBe('Bearer kobold key');
        expect(plain.headers['x-override']).toBeUndefined();
        expect(overridden.headers).toMatchObject({ authorization: 'Bearer kobold key', 'x-override': 'from config' });
    });

    test('embeddings: refusals and failures', async () => {
        const visitor = await servers.open();
        expect((await visitor.same({ path: embed, json: { items: ['a'] } }, 400)).text).toBe('Bad Request');
        await visitor.same({ path: embed, json: { server: '', items: ['a'] } }, 400);
        expect(await servers.pair.sameOutbound()).toEqual([]);

        const notAList = await visitor.same({ path: embed, json: { server, items: ['a'] } }, 500);
        expect(notAList.text).toBe('Internal Server Error');
        expect(notAList.headers['content-type']).toEqual(['text/plain; charset=utf-8']);
        servers.pair.answerOutbound(provider({ 'POST /api/extra/embeddings': [200, { data: { 0: [1] } }] }));
        await visitor.same({ path: embed, json: { server, items: ['a'] } }, 500);
        servers.pair.answerOutbound((request, response) => void response.end('<html>'));
        const notJson = await visitor.same({ path: embed, json: { server, items: ['a'] } }, 500);
        expect(notJson.text).toBe('Internal server error');
        expect(notJson.headers['content-type']).toEqual(['text/html; charset=utf-8']);
        servers.pair.answerOutbound((request, response) => void response.destroy());
        await visitor.same({ path: embed, json: { server, items: ['a'] } }, 500);
        expect(await servers.pair.sameOutbound()).toHaveLength(4);

        // An address that is not one, and one that is not a text.
        await visitor.same({ path: embed, json: { server: 'not an address', items: ['a'] } }, 500);
        await visitor.same({ path: embed, json: { server: 5001, items: ['a'] } }, 500);
        expect(await servers.pair.sameOutbound()).toEqual([]);
    });

    test('a sound is transcribed and its upload removed', async () => {
        const visitor = await servers.open();
        await visitor.same(
            { path: '/api/secrets/write', json: { key: 'api_key_koboldcpp', value: 'kobold key' } },
            200,
        );
        const text = { text: 'Hello there ☂', segments: [{ start: 0, end: 1.5 }] };
        servers.pair.answerOutbound(provider({ 'POST /api/extra/transcribe': [200, text] }));
        const answer = await visitor.same(
            { path: transcribe, form: formWithFile('sound.wav', WAV, { server: `${server}/v1` }) },
            200,
        );
        expect(answer.json).toEqual(text);
        expect(answer.headers['content-type']).toEqual(['application/json; charset=utf-8']);
        expect(await servers.pair.sameOutbound()).toMatchObject([
            {
                method: 'POST',
                url: 'http://kobold.test:5001/api/extra/transcribe',
                headers: { authorization: 'Bearer kobold key' },
                body: { prompt: '', audio_data: WAV.toString('base64') },
                state: 'answered',
            },
        ]);
        expect(leftUploads()).toEqual([[], []]);
        await servers.pair.sameData();

        // JSON that is not an object is passed on as it is.
        servers.pair.answerOutbound(provider({ 'POST /api/extra/transcribe': [200, 'only a text'] }));
        const plain = await visitor.same({ path: transcribe, form: formWithFile('sound.wav', WAV, { server }) }, 200);
        expect(plain.raw.body?.toString()).toBe('"only a text"');
        expect(plain.headers['content-type']).toEqual(['application/json; charset=utf-8']);
    });

    test('transcription: refusals, failures and what happens to the upload', async () => {
        const visitor = await servers.open();
        const withSound = (fields = {}) => ({ path: transcribe, form: formWithFile('sound.wav', WAV, fields) });

        // No sound, or no server: refused before the provider is asked.
        expect((await visitor.same({ path: transcribe, json: { server } }, 400)).text).toBe('Bad Request');
        await visitor.same({ path: transcribe, form: new FormData() }, 400);
        const onlyServer = new FormData();
        onlyServer.set('server', server);
        await visitor.same({ path: transcribe, form: onlyServer }, 400);
        expect(leftUploads()).toEqual([[], []]);
        // A sound without a server is refused, and its upload stays.
        await visitor.same(withSound(), 400);
        expect(leftUploads().map((files) => files.length)).toEqual([1, 1]);
        await servers.pair.sameData();
        servers.pair.eachSide((side) => {
            const folder = path.join(side.dataRoot, '_uploads');
            fs.readdirSync(folder).forEach((file) => fs.rmSync(path.join(folder, file)));
        });
        expect(await servers.pair.sameOutbound()).toEqual([]);

        // The upload is removed before the provider is asked, so it is gone whatever happens next.
        servers.pair.answerOutbound(provider({ 'POST /api/extra/transcribe': [503, { error: 'Busy ☂' }] }));
        const failed = await visitor.same(withSound({ server }), 500);
        expect(failed.raw.body?.toString()).toBe('{"error":"Busy ☂"}');
        expect(failed.headers['content-type']).toEqual(['text/html; charset=utf-8']);
        servers.pair.answerOutbound((request, response) => void response.writeHead(502).end());
        const empty = await visitor.same(withSound({ server }), 500);
        expect(empty.raw.body?.length ?? 0).toBe(0);
        servers.pair.answerOutbound((request, response) => void response.end('<html>'));
        const notJson = await visitor.same(withSound({ server }), 500);
        expect(notJson.text).toBe('Internal server error');
        servers.pair.answerOutbound((request, response) => void response.destroy());
        await visitor.same(withSound({ server }), 500);
        expect(await servers.pair.sameOutbound()).toHaveLength(4);
        await visitor.same(withSound({ server: 'not an address' }), 500);
        expect(await servers.pair.sameOutbound()).toEqual([]);
        expect(leftUploads()).toEqual([[], []]);
        await servers.pair.sameData();
    });
});
