import path from 'node:path';
import fs from 'node:fs';

import sanitize from 'sanitize-filename';

import {
    ensureIndex,
    readIndex,
    saveIndex,
    search,
    entry,
    forgetIndexes,
    CorruptIndex,
    type Match,
} from '../vectors/index.ts';
import type { VectorOptions, VectorItem } from '../schemas/vectors.ts';
import type { UserDirectoryList } from '../users.ts';
import { type Context, createRouter, getQuery, getUser, redirect, send, sendJson, sendStatus } from '../routing.ts';
import { getBody } from '../request-body.ts';
import { createTurns, isPathUnderParent } from '../util.ts';
import { getNomicAIBatchVector, NOMIC_MODEL } from '../vectors/nomicai-vectors.ts';
import { getOpenAIBatchVector, OPENAI_VECTOR_SOURCES } from '../vectors/openai-vectors.ts';
import { getMakerSuiteBatchVector, getVertexBatchVector } from '../vectors/google-vectors.ts';
import { getCohereBatchVector } from '../vectors/cohere-vectors.ts';
import { getLocalBatchVector } from '../vectors/local-vectors.ts';
import { getOllamaBatchVector } from '../vectors/ollama-vectors.ts';

// Don't forget to add new sources to the SOURCES array
const SOURCES = [
    'mistral',
    'openai',
    'palm',
    'togetherai',
    'nomicai',
    'cohere',
    'ollama',
    'llamacpp',
    'vllm',
    'koboldcpp',
    'vertexai',
    'electronhub',
    'openrouter',
    'chutes',
    'nanogpt',
    'siliconflow',
    'workers_ai',
] as const;

// Sources that are no longer supported. Requests that use them are rejected, but /purge and /purge-all
// still delete their stored vectors.
const REMOVED_SOURCES = ['transformers', 'extras', 'webllm'];

/** An empty path component would target the entire provider folder. */
function hasCollectionName(id: string | number) {
    return Boolean(id && sanitize(String(id)));
}

type SourceSettings = Exclude<ReturnType<typeof getSourceSettings>, Response>;
type CollectionMatch = { collectionId: string; result: Match };
type Matches = { hashes: number[]; metadata: VectorItem[] };

/** Gets the vector for the given text batch from the given source. */
async function getBatchVector(
    settings: SourceSettings,
    texts: string[],
    isQuery: boolean,
    directories: UserDirectoryList,
): Promise<number[][]> {
    const { source } = settings;
    switch (source) {
        case 'nomicai':
            return getNomicAIBatchVector(texts, directories);
        case 'togetherai':
        case 'mistral':
        case 'openai':
        case 'electronhub':
        case 'openrouter':
        case 'chutes':
        case 'nanogpt':
        case 'siliconflow':
        case 'workers_ai':
            return getOpenAIBatchVector(
                texts,
                source,
                directories,
                settings.model,
                'urlOverride' in settings ? settings.urlOverride : undefined,
            );
        case 'palm':
            return getMakerSuiteBatchVector(texts, settings.model, settings.request);
        case 'vertexai':
            return getVertexBatchVector(texts, settings.model, settings.request);
        case 'cohere':
            return getCohereBatchVector(texts, isQuery, directories, settings.model);
        case 'llamacpp':
        case 'vllm':
            return getLocalBatchVector(texts, settings.apiUrl, directories, {
                type: source,
                model: settings.model,
            });
        case 'ollama':
            return getOllamaBatchVector(texts, settings.apiUrl, settings.model, settings.keep, directories);
        case 'koboldcpp':
            return texts.map((text) => settings.embeddings[text]);
        default:
            throw new Error(`Unknown vector source ${source}`);
    }
}

function getSourceSettings(c: Context, body: VectorOptions) {
    if (REMOVED_SOURCES.includes(body.source)) {
        return send(c, `Vector source "${body.source}" is no longer supported`, 400);
    }
    const source = SOURCES.find((name) => name === body.source);
    if (!source) return send(c, 'Unknown vector source', 400);

    switch (source) {
        case 'togetherai':
        case 'openai':
        case 'cohere':
            return { source, model: String(body.model) };
        case 'electronhub':
        case 'nanogpt':
        case 'chutes':
            return { source, model: body.model || OPENAI_VECTOR_SOURCES[source].model };
        case 'openrouter':
            // Existing index folders use the stringified model, even when it was omitted.
            return { source, model: String(body.model) || OPENAI_VECTOR_SOURCES[source].model };
        case 'llamacpp':
        case 'vllm':
            return {
                source,
                apiUrl: String(body.apiUrl),
                model: source === 'llamacpp' ? body.model?.trim() || '' : String(body.model),
            };
        case 'ollama':
            return {
                source,
                apiUrl: String(body.apiUrl),
                model: String(body.model),
                keep: Boolean(body.keep),
            };
        case 'palm':
        case 'vertexai':
            return {
                source,
                model: body.model || 'text-embedding-005',
                request: { user: getUser(c), body },
            };
        case 'mistral':
            return {
                source,
                model: OPENAI_VECTOR_SOURCES[source].model,
            };
        case 'nomicai':
            return {
                source,
                model: NOMIC_MODEL,
            };
        case 'koboldcpp':
            return {
                source,
                model: String(body.model),
                embeddings: body.embeddings ?? {},
            };
        case 'siliconflow':
            return {
                source,
                model: body.model || OPENAI_VECTOR_SOURCES[source].model,
                urlOverride: body.siliconflow_endpoint === 'cn' ? 'https://api.siliconflow.cn/v1' : null,
            };
        case 'workers_ai': {
            const accountId = String(body.workers_ai_account_id || '').trim();
            return {
                source,
                model: body.model || OPENAI_VECTOR_SOURCES[source].model,
                urlOverride: accountId
                    ? `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/v1`
                    : null,
            };
        }
    }
}

// Serialize reads, writes and purges per user, without waiting for an embedding provider in the queue.
const inTurn = createTurns();

/** Each waiting insert has its own token, even when two target the same file. */
const pendingInserts = new Set<{ file: string }>();

function forget(folder: string) {
    forgetIndexes(folder);
    // Even a list request can recreate the index before the embedding request finishes.
    for (const pending of pendingInserts) {
        if (isPathUnderParent(folder, pending.file)) pendingInserts.delete(pending);
    }
}

function withIndex<T>(
    directories: UserDirectoryList,
    collectionId: string,
    settings: SourceSettings,
    use: (file: string) => T | Promise<T>,
) {
    return inTurn(directories.vectors, async () => {
        const { source, model } = settings;
        const file = path.join(
            directories.vectors,
            sanitize(source),
            sanitize(collectionId),
            sanitize(model),
            'index.json',
        );
        await ensureIndex(file);
        return use(file);
    });
}

/** Inserts items into the vector collection */
async function insertVectorItems(
    directories: UserDirectoryList,
    collectionId: string,
    settings: SourceSettings,
    items: VectorItem[],
) {
    // As before, create the index or catch a corrupt one before sending any text to the provider.
    const pending = await withIndex(directories, collectionId, settings, async (file) => {
        await readIndex(file);
        const token = { file };
        pendingInserts.add(token);
        return token;
    });

    function checkPending() {
        if (!pendingInserts.has(pending)) throw new Error('Vector index was purged during insertion');
    }

    try {
        const batchSize = 10;
        const vectors: number[][] = [];
        for (let offset = 0; offset < items.length; offset += batchSize) {
            const texts = items.slice(offset, offset + batchSize).map((item) => item.text);
            const batch = await getBatchVector(settings, texts, false, directories);
            checkPending();
            vectors.push(...batch);
        }

        await inTurn(directories.vectors, async () => {
            checkPending();
            const index = await readIndex(pending.file);
            const additions = items.map((metadata, i) => entry(metadata, vectors[i]));
            await saveIndex(pending.file, { ...index, items: index.items.concat(additions) });
        });
    } finally {
        pendingInserts.delete(pending);
    }
}

/** Gets the hashes of the items in the vector collection */
async function getSavedHashes(
    directories: UserDirectoryList,
    collectionId: string,
    settings: SourceSettings,
): Promise<number[]> {
    return withIndex(directories, collectionId, settings, async (file) => {
        const index = await readIndex(file);
        return index.items.map(({ metadata }) => Number(metadata.hash));
    });
}

/** Deletes items from the vector collection by hash */
async function deleteVectorItems(
    directories: UserDirectoryList,
    collectionId: string,
    settings: SourceSettings,
    hashes: ReadonlySet<number>,
) {
    await withIndex(directories, collectionId, settings, async (file) => {
        const index = await readIndex(file);
        const items = index.items.filter(({ metadata }) => !hashes.has(Number(metadata.hash)));
        if (items.length !== index.items.length) await saveIndex(file, { ...index, items });
    });
}

/** Single-collection searches apply the threshold to metadata only. Hashes cover all top K matches. */
async function queryCollection(
    directories: UserDirectoryList,
    collectionId: string,
    settings: SourceSettings,
    searchText: string,
    topK: number,
    threshold: number,
): Promise<Matches> {
    const file = await withIndex(directories, collectionId, settings, (file) => file);
    const [vector] = await getBatchVector(settings, [searchText], true, directories);
    const result = await inTurn(directories.vectors, async () => search(await readIndex(file), vector, topK));
    const metadata = result.filter((x) => x.score >= threshold).map((x) => x.metadata);
    const hashes = result.map((x) => Number(x.metadata.hash));
    return { metadata, hashes };
}

/** Rank matches across collections before grouping them by collection ID. */
function groupMatches(results: CollectionMatch[], topK: number, threshold: number) {
    const sortedResults = results
        .sort((a, b) => b.result.score - a.result.score)
        .filter((x) => x.result.score >= threshold)
        .slice(0, topK);

    const groupedResults: Record<string, Matches> = Object.create(null);
    for (const { collectionId, result } of sortedResults) {
        const group = (groupedResults[collectionId] ??= { hashes: [], metadata: [] });
        group.hashes.push(Number(result.metadata.hash));
        group.metadata.push(result.metadata);
    }

    return groupedResults;
}

/** Only recover the index that failed, even when the request names multiple collections. */
async function handleIndexError(c: Context, error: unknown) {
    if (error instanceof CorruptIndex && !getQuery(c).regenerated) {
        await inTurn(getUser(c).directories.vectors, async () => {
            if (await error.removeIfUnchanged()) {
                console.warn(`Corrupted index detected at ${error.file}, regenerating...`);
                forget(error.file);
            }
        });
        const retry = new URL(c.req.url);
        retry.searchParams.set('regenerated', 'true');
        return redirect(c, retry.pathname + retry.search, 307);
    }

    console.error(error);
    return sendStatus(c, 500);
}

async function withCollection(
    c: Context,
    body: VectorOptions & { collectionId: string | number },
    use: (collectionId: string, settings: SourceSettings) => Promise<Response>,
) {
    if (!hasCollectionName(body.collectionId)) return sendStatus(c, 400);

    const collectionId = String(body.collectionId);
    try {
        const settings = getSourceSettings(c, body);
        if (settings instanceof Response) return settings;
        return await use(collectionId, settings);
    } catch (error) {
        return handleIndexError(c, error);
    }
}

export const router = createRouter();

router.post('/query', async (c) => {
    const body = getBody<'POST /api/vector/query'>(c);
    if (!body.searchText) return sendStatus(c, 400);
    return withCollection(c, body, async (collectionId, settings) => {
        const { searchText } = body;
        const topK = Number(body.topK) || 10;
        const threshold = Number(body.threshold) || 0;
        const results = await queryCollection(
            getUser(c).directories,
            collectionId,
            settings,
            searchText,
            topK,
            threshold,
        );
        return sendJson(c, results);
    });
});

router.post('/query-multi', async (c) => {
    try {
        const body = getBody<'POST /api/vector/query-multi'>(c);
        if (!body.searchText) {
            return sendStatus(c, 400);
        }

        const collectionIds = body.collectionIds.map(String);
        if (!collectionIds.every(hasCollectionName)) {
            return sendStatus(c, 400);
        }

        const { searchText } = body;
        const topK = Number(body.topK) || 10;
        const threshold = Number(body.threshold) || 0.0;
        const settings = getSourceSettings(c, body);
        if (settings instanceof Response) return settings;

        const directories = getUser(c).directories;
        const [vector] = await getBatchVector(settings, [searchText], true, directories);
        const results: CollectionMatch[] = [];
        for (const collectionId of collectionIds) {
            const matches = await withIndex(directories, collectionId, settings, async (file) =>
                search(await readIndex(file), vector, topK),
            );
            results.push(...matches.map((result) => ({ collectionId, result })));
        }
        return sendJson(c, groupMatches(results, topK, threshold));
    } catch (error) {
        return handleIndexError(c, error);
    }
});

router.post('/insert', async (c) => {
    const body = getBody<'POST /api/vector/insert'>(c);
    return withCollection(c, body, async (collectionId, settings) => {
        const items = body.items.map(({ hash, text, index }) => ({ hash, text, index }));
        await insertVectorItems(getUser(c).directories, collectionId, settings, items);
        return sendStatus(c, 200);
    });
});

router.post('/list', async (c) => {
    const body = getBody<'POST /api/vector/list'>(c);
    return withCollection(c, body, async (collectionId, settings) => {
        const hashes = await getSavedHashes(getUser(c).directories, collectionId, settings);
        return sendJson(c, hashes);
    });
});

router.post('/delete', async (c) => {
    const body = getBody<'POST /api/vector/delete'>(c);
    return withCollection(c, body, async (collectionId, settings) => {
        const hashes = new Set(body.hashes.map(Number));
        await deleteVectorItems(getUser(c).directories, collectionId, settings, hashes);
        return sendStatus(c, 200);
    });
});

async function purge(directories: UserDirectoryList, collectionId?: string) {
    const folder = sanitize(collectionId ?? '');
    await inTurn(directories.vectors, async () => {
        for (const source of [...SOURCES, ...REMOVED_SOURCES]) {
            const sourcePath = path.join(directories.vectors, source, folder);
            forget(sourcePath);
            if (!fs.existsSync(sourcePath)) {
                continue;
            }
            await fs.promises.rm(sourcePath, { recursive: true });
            console.info(`Deleted vector ${collectionId === undefined ? 'source store' : 'index'} at ${sourcePath}`);
        }
    });
}

router.post('/purge-all', async (c) => {
    try {
        await purge(getUser(c).directories);
        return sendStatus(c, 200);
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});

router.post('/purge', async (c) => {
    try {
        const { collectionId } = getBody<'POST /api/vector/purge'>(c);
        if (!hasCollectionName(collectionId)) {
            return sendStatus(c, 400);
        }

        await purge(getUser(c).directories, String(collectionId));
        return sendStatus(c, 200);
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});
