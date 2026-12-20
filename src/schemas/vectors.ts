import { z } from 'zod';
import { identifier, text, numeric, flag } from './provider-fields.ts';

const collectionId = identifier;
const query = z.looseObject({ regenerated: text });
const item = z.looseObject({ hash: numeric, text: z.string(), index: numeric });
// Embeddings are indexed by prompt text. Never include these keys in an issue path.
const embeddings = z.custom<Record<string, number[]>>(
    (value) =>
        typeof value === 'object' &&
        value !== null &&
        !Array.isArray(value) &&
        Object.values(value).every((row) => Array.isArray(row) && row.every((n) => typeof n === 'number')),
);
const options = {
    model: text,
    apiUrl: text,
    api: text,
    keep: flag,
    embeddings: embeddings.nullish(),
    vertexai_auth_mode: text,
    vertexai_region: text,
    vertexai_express_project_id: text,
    siliconflow_endpoint: text,
    workers_ai_account_id: identifier.nullish(),
};
const source = { ...options, source: z.string() };
const search = { ...source, searchText: z.string(), topK: numeric.nullish(), threshold: numeric.nullish() };

export type VectorOptions = z.input<z.ZodObject<typeof source>>;
export type VectorItem = Pick<z.input<typeof item>, 'hash' | 'text' | 'index'>;

export const vectors = {
    'POST /api/vector/query': { query, body: z.looseObject({ ...search, collectionId }) },
    'POST /api/vector/query-multi': { query, body: z.looseObject({ ...search, collectionIds: z.array(collectionId) }) },
    'POST /api/vector/list': { query, body: z.looseObject({ ...source, collectionId }) },
    'POST /api/vector/insert': { query, body: z.looseObject({ ...source, collectionId, items: z.array(item) }) },
    'POST /api/vector/delete': { query, body: z.looseObject({ ...source, collectionId, hashes: z.array(numeric) }) },
    'POST /api/vector/purge': { body: z.looseObject({ collectionId }) },
    'POST /api/vector/purge-all': {},
};
