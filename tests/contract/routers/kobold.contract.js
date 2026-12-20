import { describe, expect, test } from 'vitest';

import { provider } from '../util/outbound.js';
import { usePair } from '../util/pair.js';

describe('KoboldCpp: embeddings', () => {
    const server = 'http://kobold.test:5001';
    const servers = usePair({
        config: { requestOverrides: [{ hosts: ['override.test:5001'], headers: { 'X-Override': 'from config' } }] },
    });
    const embed = '/api/backends/kobold/embed';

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
        expect(
            (
                await visitor.same(
                    { path: embed, json: { items: ['a'] }, schemaIssue: 'body.server (expected string)' },
                    400,
                )
            ).text,
        ).toBe('Bad Request');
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
        await visitor.same(
            { path: embed, json: { server: 5001, items: ['a'] }, schemaIssue: 'body.server (expected string)' },
            500,
        );
        expect(await servers.pair.sameOutbound()).toEqual([]);
    });
});
