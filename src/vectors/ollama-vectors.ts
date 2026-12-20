import fetch from 'node-fetch';
import type { UserDirectoryList } from '../users.js';
import { setAdditionalHeadersByType } from '../additional-headers.ts';
import { TEXTGEN_TYPES } from '../constants.js';

/** Set keep to leave the model loaded in memory. */
export async function getOllamaBatchVector(
    texts: string[],
    apiUrl: string,
    model: string,
    keep: boolean,
    directories: UserDirectoryList,
): Promise<number[][]> {
    const url = new URL(apiUrl);
    url.pathname = '/api/embed';

    const headers = {};
    setAdditionalHeadersByType(headers, TEXTGEN_TYPES.OLLAMA, apiUrl, directories);

    const response = await fetch(url, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...headers,
        },
        body: JSON.stringify({
            input: texts,
            model,
            keep_alive: keep ? -1 : undefined,
            truncate: true,
        }),
    });

    if (!response.ok) {
        const responseText = await response.text();
        throw new Error(`Ollama: Failed to get batch vectors: ${response.statusText} ${responseText}`);
    }

    const data = (await response.json()) as { embeddings?: number[][] };

    if (!Array.isArray(data?.embeddings)) {
        throw new Error('API response was not an array');
    }

    return data.embeddings;
}
