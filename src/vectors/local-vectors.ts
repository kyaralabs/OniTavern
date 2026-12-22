import fetch from 'node-fetch';
import urlJoin from 'url-join';
import { orderedEmbeddings } from './embeddings.ts';
import type { UserDirectoryList } from '../users.ts';
import { setAdditionalHeadersByType } from '../additional-headers.ts';
import { trimV1 } from '../util.ts';

type LocalProvider = { type: 'llamacpp' | 'vllm'; model: string };

export async function getLocalBatchVector(
    texts: string[],
    apiUrl: string,
    directories: UserDirectoryList,
    provider: LocalProvider,
): Promise<number[][]> {
    const url = new URL(urlJoin(trimV1(apiUrl), '/v1/embeddings'));

    const headers = {};
    const isVllm = provider.type === 'vllm';
    setAdditionalHeadersByType(headers, provider.type, apiUrl, directories);

    const response = await fetch(url, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...headers,
        },
        body: JSON.stringify({ input: texts, model: isVllm ? provider.model : provider.model || undefined }),
    });

    if (!response.ok) {
        const responseText = await response.text();
        const name = isVllm ? 'VLLM' : 'LlamaCpp';
        throw new Error(`${name}: Failed to get vector for text: ${response.statusText} ${responseText}`);
    }

    return orderedEmbeddings(await response.json());
}
