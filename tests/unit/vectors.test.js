import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';

import { ApiClient, createDataRoot, startServer } from '../util/test-server.js';

const dataRoot = createDataRoot();
const local = { source: 'koboldcpp', model: 'directions', embeddings: { east: [1, 0] } };
const item = { hash: 11, index: 0, text: 'east' };
/** @type {Awaited<ReturnType<typeof startServer>>} */
let server;
/** @type {ApiClient} */
let api;

beforeAll(async () => {
    server = await startServer({ dataRoot });
    api = await new ApiClient(server.url).init();
}, 30_000);

afterAll(async () => {
    await server?.stop();
    fs.rmSync(dataRoot, { recursive: true, force: true });
});

test('multi-search rebuilds only the broken index, ignoring an unrelated collectionId', async () => {
    for (const collectionId of ['healthy', 'broken', 'unrelated']) {
        const response = await api.post('/api/vector/insert', { ...local, collectionId, items: [item] });
        expect(response.status).toBe(200);
    }
    const folder = path.join(dataRoot, 'default-user', 'vectors', local.source, 'broken', local.model);
    fs.writeFileSync(path.join(folder, 'index.json'), '{');

    const response = await api.post('/api/vector/query-multi?view=compact', {
        ...local,
        collectionIds: ['healthy', 'broken'],
        collectionId: 'unrelated',
        searchText: 'east',
    });
    expect(await api.postJson('/api/vector/list', { ...local, collectionId: 'unrelated' })).toEqual([item.hash]);
    expect(new URL(response.url).search).toBe('?view=compact&regenerated=true');
    expect(await response.json()).toEqual({ healthy: { hashes: [item.hash], metadata: [item] } });
});

test('multi-search can group matches under a collection named constructor', async () => {
    const collectionId = 'constructor';
    const response = await api.post('/api/vector/insert', { ...local, collectionId, items: [item] });
    expect(response.status).toBe(200);
    const matches = await api.postJson('/api/vector/query-multi', {
        ...local,
        collectionIds: [collectionId],
        searchText: 'east',
    });
    expect(matches).toEqual({ [collectionId]: { hashes: [item.hash], metadata: [item] } });
});

test('deleting a listed hash removes every matching vector, including hashes stored as strings', async () => {
    const collection = { ...local, collectionId: 'mixed-hashes' };
    const items = [11, '11', '012', 13].map((hash, index) => ({ ...item, hash, index }));
    expect((await api.post('/api/vector/insert', { ...collection, items })).status).toBe(200);
    expect(await api.postJson('/api/vector/list', collection)).toEqual([11, 11, 12, 13]);

    const response = await api.post('/api/vector/delete', { ...collection, hashes: [11, '12'] });
    expect(response.status).toBe(200);
    expect(await api.postJson('/api/vector/list', collection)).toEqual([13]);
});

test('recovering the default llama.cpp index leaves a restored named model intact', async () => {
    const collection = { source: 'llamacpp', collectionId: 'restored' };
    const named = { ...collection, model: 'named' };
    const folder = path.join(dataRoot, 'default-user', 'vectors', collection.source, collection.collectionId);
    expect(await api.postJson('/api/vector/list', named)).toEqual([]);

    const saved = { id: 'existing', metadata: item, vector: [1, 0], norm: 1 };
    const file = path.join(folder, named.model, 'index.json');
    fs.writeFileSync(file, JSON.stringify({ version: 1, metadata_config: {}, items: [saved] }));
    expect(await api.postJson('/api/vector/list', named)).toEqual([item.hash]);

    fs.writeFileSync(path.join(folder, 'index.json'), '{');
    expect(await api.postJson('/api/vector/list', collection)).toEqual([]);
    expect(await api.postJson('/api/vector/list', named)).toEqual([item.hash]);
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).items).toEqual([saved]);
});
