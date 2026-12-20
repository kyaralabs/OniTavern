import fetch from 'node-fetch';
import type { UserDirectoryList } from '../users.ts';
import { SECRET_KEYS, readSecret } from '../endpoints/secrets.ts';

export const NOMIC_MODEL = 'nomic-embed-text-v1.5';

export async function getNomicAIBatchVector(texts: string[], directories: UserDirectoryList): Promise<number[][]> {
    const key = readSecret(directories, SECRET_KEYS.NOMICAI);

    if (!key) {
        console.warn('No API key found');
        throw new Error('No API key found');
    }

    const response = await fetch('https://api-atlas.nomic.ai/v1/embedding/text', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify({
            texts,
            model: NOMIC_MODEL,
        }),
    });

    if (!response.ok) {
        const text = await response.text();
        console.warn('API request failed', response.statusText, text);
        throw new Error('API request failed');
    }

    const data = (await response.json()) as { embeddings?: number[][] };
    if (!Array.isArray(data?.embeddings)) {
        console.warn('API response was not an array');
        throw new Error('API response was not an array');
    }

    return data.embeddings;
}
