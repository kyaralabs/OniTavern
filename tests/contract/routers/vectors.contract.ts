import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';

import { provider } from '../util/outbound.ts';
import { usePair } from '../util/pair.ts';

type EmbedRequest = { input: string[]; keep_alive?: number };

describe('vector collections', () => {
    const servers = usePair();
    const local = {
        source: 'koboldcpp',
        model: 'directions',
        embeddings: { east: [1, 0], north: [0, 1], both: [3, 4], ask: [1, 0] },
    };
    const east = { hash: 11, index: 0, text: 'east' };
    const north = { hash: 22, index: 1, text: 'north' };
    const both = { hash: 33, index: 2, text: 'both' };
    const insert = '/api/vector/insert';
    const list = '/api/vector/list';
    const query = '/api/vector/query';
    const multi = '/api/vector/query-multi';
    const remove = '/api/vector/delete';

    test('insert, list, search and delete stay within one model of a collection', async () => {
        const visitor = await servers.open();
        const json = { ...local, collectionId: 'Chat ☂' };
        const items = [north, both, east];
        await visitor.same({ path: insert, json: { ...json, items } }, 200);
        expect((await visitor.same({ path: list, json }, 200)).json).toEqual([22, 33, 11]);
        const other = { ...json, model: 'second' };
        expect((await visitor.same({ path: list, json: other }, 200)).json).toEqual([]);
        await servers.pair.sameData();

        const result = await visitor.same({ path: query, json: { ...json, searchText: 'ask', topK: 2 } }, 200);
        expect(result.json).toEqual({ hashes: [11, 33], metadata: [east, both] });
        await visitor.same({ path: query, json: { ...json, searchText: 'ask', threshold: 0.8 } }, 200);
        await visitor.same({ path: remove, json: { ...json, hashes: ['22', 11] } }, 200);
        expect((await visitor.same({ path: list, json }, 200)).json).toEqual([33]);
        expect(await servers.pair.sameOutbound()).toEqual([]);
    });

    test('a threshold keeps the original precision and order of tied chunks', async () => {
        const visitor = await servers.open();
        const json = {
            ...local,
            collectionId: 'boundary',
            embeddings: { ask: [1, 0], east: [0.8, 0.6], north: [0.799999999, 0.6], both: [4, 3], zero: [0, 0] },
        };
        const chunk = { ...both, hash: east.hash };
        const items = [north, east, chunk, { hash: 44, index: 3, text: 'zero' }];
        await visitor.same({ path: insert, json: { ...json, items } }, 200);
        const result = await visitor.same({ path: query, json: { ...json, searchText: 'ask', threshold: 0.8 } }, 200);
        expect(result.json).toEqual({ hashes: [11, 11, 22, 44], metadata: [east, chunk] });
    });

    test('listing a named model opens its own index for each provider', async () => {
        const visitor = await servers.open();
        // The list is empty either way. The directory comparison catches an ignored model.
        for (const source of ['openai', 'togetherai', 'cohere', 'openrouter', 'electronhub', 'nanogpt']) {
            const json = { source, collectionId: 'models', model: 'custom-embed' };
            await visitor.same({ path: list, json }, 200);
        }
    });

    test('a multi-collection search ranks matches across collections before grouping them', async () => {
        const visitor = await servers.open();
        await visitor.same({ path: insert, json: { ...local, collectionId: 'a?', items: [both, north] } }, 200);
        await visitor.same({ path: insert, json: { ...local, collectionId: 'b', items: [east] } }, 200);
        const json = { ...local, collectionIds: ['a?', 'b'], searchText: 'ask' };
        const best = await visitor.same({ path: multi, json: { ...json, topK: 1 } }, 200);
        expect(best.json).toEqual({ b: { hashes: [11], metadata: [east] } });
        const matches = await visitor.same({ path: multi, json: { ...json, threshold: 0.5 } }, 200);
        expect(matches.json).toEqual({
            b: { hashes: [11], metadata: [east] },
            'a?': { hashes: [33], metadata: [both] },
        });
    });

    test('unknown and retired sources are refused before contacting a provider', async () => {
        const visitor = await servers.open();
        const body = { collectionId: 'bad', collectionIds: ['bad'], items: [east], hashes: [11], searchText: 'ask' };
        for (const route of [query, multi, insert, list, remove]) {
            await visitor.same({ path: route, json: { ...body, source: 'unknown' } }, 400);
        }
        await visitor.same({ path: query, json: body, schemaIssue: 'body.source (expected string)' }, 400);
        for (const source of ['extras', 'webllm', 'transformers']) {
            await visitor.same({ path: query, json: { ...body, source } }, 400);
        }
        expect(await servers.pair.sameOutbound()).toEqual([]);
    });

    test('invalid JSON from the embedding provider leaves a healthy index intact', async () => {
        const visitor = await servers.open();
        const json = { source: 'ollama', model: 'small', apiUrl: 'http://local.example', collectionId: 'healthy' };
        servers.pair.answerOutbound(provider({ 'POST /api/embed': [200, { embeddings: [[1, 0]] }] }));
        await visitor.same({ path: insert, json: { ...json, items: [east] } }, 200);

        servers.pair.answerOutbound((_, reply) => void reply.end('{"embeddings":'));
        const { reference, candidate } = await visitor.send({ path: query, json: { ...json, searchText: 'ask' } });
        expect(reference.description.status).toBe(307);
        expect(reference.description.headers?.location).toEqual([query + '?regenerated=true']);
        expect(candidate.description.status).toBe(500);
        expect(candidate.exchange.body?.toString()).toBe('Internal Server Error');

        const saved = await visitor.send({ path: list, json });
        expect(saved.reference.description.body?.json).toEqual([]);
        expect(saved.candidate.description.body?.json).toEqual([east.hash]);
        // Remove the entry lost by the reference so the remaining files are compared as usual.
        await visitor.same({ path: remove, json: { ...json, hashes: [east.hash] } }, 200);
    });

    test('Studio and Vertex get the signed-in user’s Google settings for insertion and search', async () => {
        const visitor = await servers.open();
        await visitor.same({ path: '/api/secrets/write', json: { key: 'api_key_makersuite', value: 'studio' } }, 200);
        servers.pair.answerOutbound(
            provider({
                'POST /v1beta/models/embed:batchEmbedContents': [200, { embeddings: [{ values: [1, 0] }] }],
                'POST /v1/publishers/google/models/embed:predict': [
                    200,
                    { predictions: [{ embeddings: { values: [1, 0] } }] },
                ],
            }),
        );
        for (const source of [
            { source: 'palm', api: 'makersuite' },
            { source: 'vertexai', api: 'vertexai', reverse_proxy: 'https://proxy.example/', proxy_password: 'vertex' },
        ]) {
            const json = { ...source, collectionId: 'google', model: 'embed' };
            await visitor.same({ path: insert, json: { ...json, items: [east] } }, 200);
            const found = await visitor.same<{ hashes: number[] }>(
                { path: query, json: { ...json, searchText: 'ask' } },
                200,
            );
            expect(found.json.hashes).toEqual([11]);
        }
        const requests = await servers.pair.sameOutbound();
        expect(requests[0].headers['x-goog-api-key']).toBe('studio');
        expect(requests[3].headers.authorization).toBe('Bearer vertex');
    });

    test('Ollama receives batches of ten and a failed insertion leaves the index intact', async () => {
        const visitor = await servers.open();
        const json = {
            source: 'ollama',
            model: 'small',
            apiUrl: 'http://local.example',
            keep: true,
            collectionId: 'long',
        };
        const items = Array.from({ length: 11 }, (_, i) => ({ index: i, hash: i, text: 'line ' + i }));
        servers.pair.answerOutbound(
            provider<EmbedRequest>({
                'POST /api/embed': ({ body }, reply) =>
                    void reply.end(JSON.stringify({ embeddings: body.input.map(() => [1, 0]) })),
            }),
        );
        await visitor.same({ path: insert, json: { ...json, items } }, 200);
        const calls = await servers.pair.sameOutbound<EmbedRequest>();
        expect(calls.map((call) => call.body?.input.length)).toEqual([10, 1]);
        expect(calls[0].body?.keep_alive).toBe(-1);
        servers.pair.answerOutbound(provider({ 'POST /api/embed': [503, {}] }));
        await visitor.same({ path: insert, json: { ...json, items: [north] } }, 500);
        expect((await visitor.same({ path: list, json }, 200)).json).toEqual(items.map((item) => item.hash));
    });

    test.for(['insert', 'purge and reopen'])('a slow embedding respects a concurrent %s', async (operation) => {
        const visitor = await servers.open();
        const { pair } = servers;
        const json = { source: 'ollama', model: 'small', apiUrl: 'http://local.example', collectionId: operation };
        pair.answerOutbound<EmbedRequest>(async ({ body }, reply, mock) => {
            if (body.input[0] === east.text) await mock.released;
            reply.end(JSON.stringify({ embeddings: [[1, 0]] }));
        });

        const slow = visitor.send({ path: insert, json: { ...json, items: [east] } });
        try {
            await Promise.all([pair.reference.outbound.asked(), pair.candidate.outbound.asked()]);
            if (operation === 'insert') {
                await visitor.same({ path: insert, json: { ...json, items: [north] }, timeoutMs: 10_000 }, 200);
            } else {
                await visitor.same({ path: '/api/vector/purge', json, timeoutMs: 10_000 }, 200);
                expect((await visitor.same({ path: list, json }, 200)).json).toEqual([]);
            }
        } finally {
            pair.eachSide(({ outbound }) => outbound.release());
        }

        const finished = await slow;
        if (operation === 'insert') {
            visitor.compare(finished, 200);
        } else {
            expect(finished.reference.description.status).toBe(200);
            expect(finished.candidate.description.status).toBe(500);
        }
        const saved = await visitor.send({ path: list, json });
        expect(saved.reference.description.body?.json).toEqual([east.hash]);
        expect(saved.candidate.description.body?.json).toEqual(operation === 'insert' ? [north.hash, east.hash] : []);
        // Remove just the entry that differs so the rest of the index is still compared on disk.
        const hashes = [operation === 'insert' ? north.hash : east.hash];
        await visitor.same({ path: remove, json: { ...json, hashes } }, 200);
    });

    test.for(['insert', 'purge'])('a pending search sees a concurrent %s', async (operation) => {
        const visitor = await servers.open();
        const { pair } = servers;
        const json = {
            source: 'ollama',
            model: 'small',
            apiUrl: 'http://local.example',
            collectionId: 'search-' + operation,
        };
        pair.answerOutbound<EmbedRequest>(async ({ body }, reply, mock) => {
            if (body.input[0] === 'ask') await mock.released;
            reply.end(JSON.stringify({ embeddings: [[1, 0]] }));
        });
        await visitor.same({ path: insert, json: { ...json, items: [east] } }, 200);
        await pair.sameOutbound();
        const pending = visitor.send({ path: query, json: { ...json, searchText: 'ask' } });
        try {
            await Promise.all([pair.reference.outbound.asked(), pair.candidate.outbound.asked()]);
            const route = operation === 'insert' ? insert : '/api/vector/purge';
            await visitor.same({ path: route, json: { ...json, items: [north] }, timeoutMs: 10_000 }, 200);
        } finally {
            pair.eachSide(({ outbound }) => outbound.release());
        }
        const result = visitor.compare<{ hashes: number[] }>(await pending, operation === 'insert' ? 200 : 500);
        if (operation === 'insert') expect(result.json.hashes).toEqual([east.hash, north.hash]);
    });

    test('a broken index redirects once to rebuild with the same POST', async () => {
        const visitor = await servers.open();
        const json = { ...local, collectionId: 'broken' };
        const route = '/API/Vector/List/';
        const retry = route + '?regenerated=true';
        for (const accept of ['text/plain', 'text/html']) {
            await visitor.same({ path: route, json }, 200);
            servers.pair.eachSide(({ userDirectory }) => {
                const file = path.join(
                    userDirectory,
                    'vectors',
                    local.source,
                    json.collectionId,
                    local.model,
                    'index.json',
                );
                fs.writeFileSync(file, '{');
            });
            await visitor.same({ path: retry, json }, 500);
            const redirect = await visitor.same({ path: route, json, headers: { accept } }, 307);
            expect(redirect.headers.location).toEqual([retry]);
            expect((await visitor.same({ path: retry, json }, 200)).json).toEqual([]);
        }
    });

    test('purging a chat named only with dots leaves other collections intact', async () => {
        const visitor = await servers.open();
        const keep = { ...local, collectionId: 'Keep' };
        await visitor.same({ path: insert, json: { ...keep, items: [east] } }, 200);

        const purge = await visitor.send({ path: '/api/vector/purge', json: { collectionId: '...' } });
        expect(purge.reference.description.status).toBe(200);
        expect(purge.candidate.description.status).toBe(400);
        const saved = await visitor.send({ path: list, json: keep });
        expect(saved.reference.description.body?.json).toEqual([]);
        expect(saved.candidate.description.body?.json).toEqual([east.hash]);
        await visitor.same({ path: '/api/vector/purge-all', json: {} }, 200);
    });

    test('a collection without a folder name cannot use the provider directory as its index', async () => {
        const visitor = await servers.open();
        const json = { ...local, collectionId: '...', items: [east], hashes: [east.hash], searchText: 'ask' };
        for (const route of [insert, list, query, multi, remove]) {
            const body = route === multi ? { ...local, collectionIds: ['valid', '...'], searchText: 'ask' } : json;
            const { reference, candidate } = await visitor.send({ path: route, json: body });
            expect(reference.description.status).toBe(200);
            expect(candidate.description.status).toBe(400);
        }
        const folder = path.join(servers.pair.candidate.userDirectory, 'vectors', local.source);
        expect(fs.existsSync(path.join(folder, local.model))).toBe(false);
        expect(fs.existsSync(path.join(folder, 'valid'))).toBe(false);
        await visitor.same({ path: '/api/vector/purge-all', json: {} }, 200);
    });

    test('purge removes all models of one collection, purge-all also removes retired sources', async () => {
        const visitor = await servers.open();
        for (const collectionId of ['keep', 'discard']) {
            for (const model of ['big', 'small']) {
                await visitor.same({ path: insert, json: { ...local, model, collectionId, items: [both] } }, 200);
            }
            servers.pair.eachSide(({ userDirectory }) => {
                const dir = path.join(userDirectory, 'vectors', 'extras', collectionId);
                fs.mkdirSync(dir, { recursive: true });
                fs.writeFileSync(path.join(dir, 'index.json'), '{}');
            });
        }
        await visitor.same({ path: '/api/vector/purge', json: { collectionId: 'discard' } }, 200);
        servers.pair.eachSide(({ userDirectory }) => {
            for (const source of [local.source, 'extras']) {
                const dir = path.join(userDirectory, 'vectors', source);
                expect(fs.existsSync(path.join(dir, 'keep'))).toBe(true);
                expect(fs.existsSync(path.join(dir, 'discard'))).toBe(false);
            }
        });
        await servers.pair.sameData();
        await visitor.same({ path: '/api/vector/purge-all', json: {} }, 200);
        servers.pair.eachSide(({ userDirectory }) =>
            expect(fs.readdirSync(path.join(userDirectory, 'vectors'))).toEqual([]),
        );
    });
});
