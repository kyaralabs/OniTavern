import fetch from 'node-fetch';
import type { UserDirectoryList } from '../users.ts';
import { SECRET_KEYS, readSecret } from '../endpoints/secrets.js';

/** Use search_query for searches and search_document when indexing texts. */
export async function getCohereBatchVector(
    texts: string[],
    isQuery: boolean,
    directories: UserDirectoryList,
    model: string,
): Promise<number[][]> {
    const key = readSecret(directories, SECRET_KEYS.COHERE);

    if (!key) {
        console.warn('No API key found');
        throw new Error('No API key found');
    }

    const response = await fetch('https://api.cohere.ai/v2/embed', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify({
            texts,
            model,
            embedding_types: ['float'],
            input_type: isQuery ? 'search_query' : 'search_document',
            truncate: 'END',
        }),
    });

    if (!response.ok) {
        const text = await response.text();
        console.warn('API request failed', response.statusText, text);
        throw new Error('API request failed');
    }

    const data = (await response.json()) as { embeddings?: { float: number[][] } };
    if (!Array.isArray(data?.embeddings?.float)) {
        console.warn('API response was not an array');
        throw new Error('API response was not an array');
    }

    return data.embeddings.float;
}
