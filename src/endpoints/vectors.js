import path from 'node:path';
import fs from 'node:fs';

import vectra from 'vectra';
import { RESPONSE_ALREADY_SENT } from '@hono/node-server/utils/response';
import sanitize from 'sanitize-filename';

import { createRouter, getBody, getQuery, getUser, send, sendJson, sendStatus } from '../routing.js';
import { createTurns, isPathUnderParent } from '../util.js';
import { getNomicAIBatchVector } from '../vectors/nomicai-vectors.js';
import { getOpenAIBatchVector } from '../vectors/openai-vectors.js';
import { getMakerSuiteBatchVector, getVertexBatchVector } from '../vectors/google-vectors.js';
import { getCohereBatchVector } from '../vectors/cohere-vectors.js';
import { getLlamaCppBatchVector } from '../vectors/llamacpp-vectors.js';
import { getVllmBatchVector } from '../vectors/vllm-vectors.js';
import { getOllamaBatchVector } from '../vectors/ollama-vectors.js';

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
];

// Sources that are no longer supported. Requests that use them are rejected, but /purge and /purge-all
// still delete their stored vectors.
const REMOVED_SOURCES = ['transformers', 'extras', 'webllm'];

/**
 * An empty path component would target the entire provider folder.
 * @param {unknown} id
 */
function hasCollectionName(id) {
    return Boolean(id && sanitize(String(id)));
}

/**
 * @param {import('../routing.js').Context} c
 * @returns {string | Response} The source or the response explaining its rejection
 */
function readSource(c) {
    const source = String(getBody(c).source ?? '');

    if (REMOVED_SOURCES.includes(source)) {
        return send(c, `Vector source "${source}" is no longer supported`, 400);
    }

    if (!SOURCES.includes(source)) {
        return send(c, 'Unknown vector source', 400);
    }

    return source;
}

/**
 * Gets the vector for the given text batch from the given source.
 * @param {string} source - The source of the vector
 * @param {Object} sourceSettings - Settings for the source, if it needs any
 * @param {string[]} texts - The array of texts to get the vector for
 * @param {boolean} isQuery - If the text is a query for embedding search
 * @param {import('../users.js').UserDirectoryList} directories - The directories object for the user
 * @returns {Promise<number[][]>} - The array of vectors for the texts
 */
async function requestEmbeddings(source, sourceSettings, texts, isQuery, directories) {
    switch (source) {
        case 'nomicai':
            return getNomicAIBatchVector(texts, source, directories);
        case 'togetherai':
        case 'mistral':
        case 'openai':
        case 'electronhub':
        case 'openrouter':
        case 'chutes':
        case 'nanogpt':
        case 'siliconflow':
        case 'workers_ai':
            return getOpenAIBatchVector(texts, source, directories, sourceSettings.model, sourceSettings.urlOverride);
        case 'palm':
            return getMakerSuiteBatchVector(texts, sourceSettings.model, sourceSettings.request);
        case 'vertexai':
            return getVertexBatchVector(texts, sourceSettings.model, sourceSettings.request);
        case 'cohere':
            return getCohereBatchVector(texts, isQuery, directories, sourceSettings.model);
        case 'llamacpp':
            return getLlamaCppBatchVector(texts, sourceSettings.apiUrl, directories);
        case 'vllm':
            return getVllmBatchVector(texts, sourceSettings.apiUrl, sourceSettings.model, directories);
        case 'ollama':
            return getOllamaBatchVector(
                texts,
                sourceSettings.apiUrl,
                sourceSettings.model,
                sourceSettings.keep,
                directories,
            );
        case 'koboldcpp':
            return texts.map((text) => sourceSettings.embeddings[text]);
        default:
            throw new Error(`Unknown vector source ${source}`);
    }
}

// Only a local index parse error should trigger index recovery.
/** @type {typeof requestEmbeddings} */
async function getBatchVector(...args) {
    try {
        return await requestEmbeddings(...args);
    } catch (error) {
        if (error instanceof SyntaxError) {
            throw new Error('Invalid JSON from the embedding provider', { cause: error });
        }
        throw error;
    }
}

/**
 * @param {string} source
 * @param {import('../routing.js').Context} c
 * @returns {object} Settings for the selected embedding provider
 */
function getSourceSettings(source, c) {
    const body = getBody(c);
    switch (source) {
        case 'togetherai':
        case 'openai':
        case 'cohere':
            return { model: String(body.model) };
        case 'electronhub':
        case 'nanogpt':
            return { model: String(body.model || 'text-embedding-3-small') };
        case 'openrouter':
            return { model: String(body.model) || 'openai/text-embedding-3-large' };
        case 'llamacpp':
            return {
                apiUrl: String(body.apiUrl),
            };
        case 'vllm':
            return {
                apiUrl: String(body.apiUrl),
                model: String(body.model),
            };
        case 'ollama':
            return {
                apiUrl: String(body.apiUrl),
                model: String(body.model),
                keep: Boolean(body.keep),
            };
        case 'palm':
        case 'vertexai':
            return {
                model: String(body.model || 'text-embedding-005'),
                request: { user: getUser(c), body },
            };
        case 'mistral':
            return {
                model: 'mistral-embed',
            };
        case 'nomicai':
            return {
                model: 'nomic-embed-text-v1.5',
            };
        case 'koboldcpp':
            return {
                model: String(body.model),
                embeddings: body.embeddings ?? {},
            };
        case 'chutes':
            return {
                model: String(body.model || 'chutes-qwen-qwen3-embedding-8b'),
            };
        case 'siliconflow':
            return {
                model: String(body.model || 'Qwen/Qwen3-Embedding-0.6B'),
                urlOverride: body.siliconflow_endpoint === 'cn' ? 'https://api.siliconflow.cn/v1' : null,
            };
        case 'workers_ai': {
            const accountId = String(body.workers_ai_account_id || '').trim();
            return {
                model: String(body.model || '@cf/baai/bge-m3'),
                urlOverride: accountId
                    ? `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/v1`
                    : null,
            };
        }
        default:
            return {};
    }
}

// Vectra rewrites index.json in place. Include reads and purges in the same queue, but never wait
// for an embedding provider in it. A purge can span all of a user's collections and models.
const inTurn = createTurns();

/** @type {Set<vectra.LocalIndex>} Inserts waiting for embeddings or their turn to write. */
const pendingInserts = new Set();

/** @param {string} folder */
function cancelInserts(folder) {
    // Even a list request can recreate the index before the embedding request finishes.
    for (const store of pendingInserts) {
        if (isPathUnderParent(folder, store.folderPath)) pendingInserts.delete(store);
    }
}

/**
 * @template T
 * @param {import('../users.js').UserDirectoryList} directories - User directories
 * @param {string} collectionId - The collection ID
 * @param {string} source - The source of the vector
 * @param {object} sourceSettings - The model for the source
 * @param {(store: vectra.LocalIndex) => T | Promise<T>} use
 */
function withIndex(directories, collectionId, source, sourceSettings, use) {
    return inTurn(directories.vectors, async () => {
        const model = sourceSettings.model || '';
        const folder = path.join(directories.vectors, sanitize(source), sanitize(collectionId), sanitize(model));
        const store = new vectra.LocalIndex(folder);
        if (!(await store.isIndexCreated())) {
            await store.createIndex();
        }
        return use(store);
    });
}

/**
 * Inserts items into the vector collection
 * @param {import('../users.js').UserDirectoryList} directories - User directories
 * @param {string} collectionId - The collection ID
 * @param {string} source - The source of the vector
 * @param {Object} sourceSettings - Settings for the source, if it needs any
 * @param {{ hash: number; text: string; index: number; }[]} items - The items to insert
 */
async function insertVectorItems(directories, collectionId, source, sourceSettings, items) {
    // As before, create the index or catch a corrupt one before sending any text to the provider.
    const store = await withIndex(directories, collectionId, source, sourceSettings, async (current) => {
        await current.getIndexStats();
        // Vectra caches the first read. Use a fresh instance when our turn to write comes.
        const next = new vectra.LocalIndex(current.folderPath);
        pendingInserts.add(next);
        return next;
    });

    function checkPending() {
        if (!pendingInserts.has(store)) throw new Error('Vector index was purged during insertion');
    }

    try {
        const batchSize = 10;
        const vectors = [];
        for (let offset = 0; offset < items.length; offset += batchSize) {
            const texts = items.slice(offset, offset + batchSize).map((item) => item.text);
            const batch = await getBatchVector(source, sourceSettings, texts, false, directories);
            checkPending();
            vectors.push(...batch);
        }

        await inTurn(directories.vectors, async () => {
            checkPending();
            await store.beginUpdate();
            for (const [i, metadata] of items.entries()) {
                await store.upsertItem({ vector: vectors[i], metadata });
            }
            await store.endUpdate();
        });
    } finally {
        pendingInserts.delete(store);
    }
}

/**
 * Gets the hashes of the items in the vector collection
 * @param {import('../users.js').UserDirectoryList} directories - User directories
 * @param {string} collectionId - The collection ID
 * @param {string} source - The source of the vector
 * @param {Object} sourceSettings - Settings for the source, if it needs any
 * @returns {Promise<number[]>} - The hashes of the items in the collection
 */
async function getSavedHashes(directories, collectionId, source, sourceSettings) {
    return withIndex(directories, collectionId, source, sourceSettings, async (store) => {
        const items = await store.listItems();
        return items.map((x) => Number(x.metadata.hash));
    });
}

/**
 * Deletes items from the vector collection by hash
 * @param {import('../users.js').UserDirectoryList} directories - User directories
 * @param {string} collectionId - The collection ID
 * @param {string} source - The source of the vector
 * @param {Object} sourceSettings - Settings for the source, if it needs any
 * @param {number[]} hashes - The hashes of the items to delete
 */
async function deleteVectorItems(directories, collectionId, source, sourceSettings, hashes) {
    await withIndex(directories, collectionId, source, sourceSettings, async (store) => {
        const items = await store.listItemsByMetadata({ hash: { $in: hashes } });
        await store.beginUpdate();
        for (const item of items) {
            await store.deleteItem(item.id);
        }
        await store.endUpdate();
    });
}

/**
 * Gets the hashes of the items in the vector collection that match the search text
 * @param {import('../users.js').UserDirectoryList} directories - User directories
 * @param {string} collectionId - The collection ID
 * @param {string} source - The source of the vector
 * @param {Object} sourceSettings - Settings for the source, if it needs any
 * @param {string} searchText - The text to search for
 * @param {number} topK - The number of results to return
 * @param {number} threshold - The threshold for the search
 * @returns {Promise<{hashes: number[], metadata: object[]}>} - The metadata of the items that match the search text
 */
async function queryCollection(directories, collectionId, source, sourceSettings, searchText, topK, threshold) {
    const folder = await withIndex(directories, collectionId, source, sourceSettings, (store) => store.folderPath);
    const [vector] = await getBatchVector(source, sourceSettings, [searchText], true, directories);

    const result = await inTurn(directories.vectors, () => new vectra.LocalIndex(folder).queryItems(vector, topK));
    const metadata = result.filter((x) => x.score >= threshold).map((x) => x.item.metadata);
    const hashes = result.map((x) => Number(x.item.metadata.hash));
    return { metadata, hashes };
}

/**
 * Queries multiple collections for the given search queries. Returns the overall top K results.
 * @param {import('../users.js').UserDirectoryList} directories - User directories
 * @param {string[]} collectionIds - The collection IDs to query
 * @param {string} source - The source of the vector
 * @param {Object} sourceSettings - Settings for the source, if it needs any
 * @param {string} searchText - The text to search for
 * @param {number} topK - The number of results to return
 * @param {number} threshold - The threshold for the search
 *
 * @returns {Promise<Record<string, { hashes: number[], metadata: object[] }>>} - The top K results from each collection
 */
async function multiQueryCollection(directories, collectionIds, source, sourceSettings, searchText, topK, threshold) {
    const [vector] = await getBatchVector(source, sourceSettings, [searchText], true, directories);
    const results = [];

    for (const collectionId of collectionIds) {
        const result = await withIndex(directories, collectionId, source, sourceSettings, (store) =>
            store.queryItems(vector, topK),
        );
        results.push(...result.map((result) => ({ collectionId, result })));
    }

    // Sort results by descending similarity, apply threshold, and take top K
    const sortedResults = results
        .sort((a, b) => b.result.score - a.result.score)
        .filter((x) => x.result.score >= threshold)
        .slice(0, topK);

    /**
     * Group the results by collection ID
     * @type {Record<string, { hashes: number[], metadata: object[] }>}
     */
    const groupedResults = {};
    for (const result of sortedResults) {
        if (!groupedResults[result.collectionId]) {
            groupedResults[result.collectionId] = { hashes: [], metadata: [] };
        }

        groupedResults[result.collectionId].hashes.push(Number(result.result.item.metadata.hash));
        groupedResults[result.collectionId].metadata.push(result.result.item.metadata);
    }

    return groupedResults;
}

/**
 * @param {import('../routing.js').Context} c
 * @param {unknown} error
 */
async function handleIndexError(c, error) {
    if (error instanceof SyntaxError && !getQuery(c).regenerated) {
        const body = getBody(c);
        const collectionId = String(body.collectionId);
        const source = String(body.source);
        const sourceSettings = getSourceSettings(source, c);

        if (hasCollectionName(collectionId) && source) {
            await withIndex(getUser(c).directories, collectionId, source, sourceSettings, async (index) => {
                console.warn(`Corrupted index detected at ${index.folderPath}, regenerating...`);
                await index.deleteIndex();
                cancelInserts(index.folderPath);
            });
            // Keep the full original URL and Express's content negotiation for the redirect.
            c.env.outgoing.redirect(307, c.env.incoming.originalUrl + '?regenerated=true');
            return RESPONSE_ALREADY_SENT;
        }
    }

    console.error(error);
    return sendStatus(c, 500);
}

export const router = createRouter();

router.post('/query', async (c) => {
    try {
        const body = getBody(c);
        if (!hasCollectionName(body.collectionId) || !body.searchText) {
            return sendStatus(c, 400);
        }

        const collectionId = String(body.collectionId);
        const searchText = String(body.searchText);
        const topK = Number(body.topK) || 10;
        const threshold = Number(body.threshold) || 0.0;
        const source = readSource(c);
        if (typeof source !== 'string') {
            return source;
        }
        const sourceSettings = getSourceSettings(source, c);

        const results = await queryCollection(
            getUser(c).directories,
            collectionId,
            source,
            sourceSettings,
            searchText,
            topK,
            threshold,
        );
        return sendJson(c, results);
    } catch (error) {
        return handleIndexError(c, error);
    }
});

router.post('/query-multi', async (c) => {
    try {
        const body = getBody(c);
        if (!Array.isArray(body.collectionIds) || !body.searchText) {
            return sendStatus(c, 400);
        }

        const collectionIds = body.collectionIds.map(String);
        if (!collectionIds.every(hasCollectionName)) {
            return sendStatus(c, 400);
        }

        const searchText = String(body.searchText);
        const topK = Number(body.topK) || 10;
        const threshold = Number(body.threshold) || 0.0;
        const source = readSource(c);
        if (typeof source !== 'string') {
            return source;
        }
        const sourceSettings = getSourceSettings(source, c);

        const results = await multiQueryCollection(
            getUser(c).directories,
            collectionIds,
            source,
            sourceSettings,
            searchText,
            topK,
            threshold,
        );
        return sendJson(c, results);
    } catch (error) {
        return handleIndexError(c, error);
    }
});

router.post('/insert', async (c) => {
    try {
        const body = getBody(c);
        if (!Array.isArray(body.items) || !hasCollectionName(body.collectionId)) {
            return sendStatus(c, 400);
        }

        const collectionId = String(body.collectionId);
        const items = body.items.map((x) => ({ hash: x.hash, text: x.text, index: x.index }));
        const source = readSource(c);
        if (typeof source !== 'string') {
            return source;
        }
        const sourceSettings = getSourceSettings(source, c);

        await insertVectorItems(getUser(c).directories, collectionId, source, sourceSettings, items);
        return sendStatus(c, 200);
    } catch (error) {
        return handleIndexError(c, error);
    }
});

router.post('/list', async (c) => {
    try {
        const body = getBody(c);
        if (!hasCollectionName(body.collectionId)) {
            return sendStatus(c, 400);
        }

        const collectionId = String(body.collectionId);
        const source = readSource(c);
        if (typeof source !== 'string') {
            return source;
        }
        const sourceSettings = getSourceSettings(source, c);

        const hashes = await getSavedHashes(getUser(c).directories, collectionId, source, sourceSettings);
        return sendJson(c, hashes);
    } catch (error) {
        return handleIndexError(c, error);
    }
});

router.post('/delete', async (c) => {
    try {
        const body = getBody(c);
        if (!Array.isArray(body.hashes) || !hasCollectionName(body.collectionId)) {
            return sendStatus(c, 400);
        }

        const collectionId = String(body.collectionId);
        const hashes = body.hashes.map((x) => Number(x));
        const source = readSource(c);
        if (typeof source !== 'string') {
            return source;
        }
        const sourceSettings = getSourceSettings(source, c);

        await deleteVectorItems(getUser(c).directories, collectionId, source, sourceSettings, hashes);
        return sendStatus(c, 200);
    } catch (error) {
        return handleIndexError(c, error);
    }
});

/**
 * @param {import('../users.js').UserDirectoryList} directories
 * @param {string} [collectionId] Omit to delete every collection
 */
async function purge(directories, collectionId) {
    const folder = sanitize(collectionId ?? '');
    await inTurn(directories.vectors, async () => {
        for (const source of [...SOURCES, ...REMOVED_SOURCES]) {
            const sourcePath = path.join(directories.vectors, source, folder);
            if (!fs.existsSync(sourcePath)) {
                continue;
            }
            await fs.promises.rm(sourcePath, { recursive: true });
            cancelInserts(sourcePath);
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
        const { collectionId } = getBody(c);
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
