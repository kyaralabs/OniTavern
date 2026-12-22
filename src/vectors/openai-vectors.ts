import fetch from 'node-fetch';
import { orderedEmbeddings } from './embeddings.ts';
import type { UserDirectoryList } from '../users.ts';
import { nanoGptUrl } from '../endpoints/backends/chat-urls.ts';
import { SECRET_KEYS, readSecret } from '../endpoints/secrets.ts';
import { OPENROUTER_HEADERS } from '../constants.ts';

export const OPENAI_VECTOR_SOURCES = {
    togetherai: {
        secretKey: SECRET_KEYS.TOGETHERAI,
        url: 'https://api.together.xyz/v1',
        model: 'togethercomputer/m2-bert-80M-32k-retrieval',
    },
    mistral: {
        secretKey: SECRET_KEYS.MISTRALAI,
        url: 'https://api.mistral.ai/v1',
        model: 'mistral-embed',
    },
    openai: {
        secretKey: SECRET_KEYS.OPENAI,
        url: 'https://api.openai.com/v1',
        model: 'text-embedding-ada-002',
    },
    electronhub: {
        secretKey: SECRET_KEYS.ELECTRONHUB,
        url: 'https://api.electronhub.ai/v1',
        model: 'text-embedding-3-small',
    },
    openrouter: {
        secretKey: SECRET_KEYS.OPENROUTER,
        url: 'https://openrouter.ai/api/v1',
        model: 'openai/text-embedding-3-large',
        headers: { ...OPENROUTER_HEADERS },
    },
    chutes: {
        secretKey: SECRET_KEYS.CHUTES,
        url: 'https://{{MODEL}}.chutes.ai/v1',
        model: 'chutes-qwen-qwen3-embedding-8b',
    },
    nanogpt: {
        secretKey: SECRET_KEYS.NANOGPT,
        get url() {
            return nanoGptUrl();
        },
        model: 'text-embedding-3-small',
    },
    siliconflow: {
        secretKey: SECRET_KEYS.SILICONFLOW,
        url: 'https://api.siliconflow.com/v1',
        model: 'Qwen/Qwen3-Embedding-0.6B',
    },
    workers_ai: {
        secretKey: SECRET_KEYS.WORKERS_AI,
        url: '', // Constructed at runtime from account ID via urlOverride
        model: '@cf/baai/bge-m3',
    },
};

/** Gets the vector for the given text batch from an OpenAI compatible endpoint. */
export async function getOpenAIBatchVector(
    texts: string[],
    source: keyof typeof OPENAI_VECTOR_SOURCES,
    directories: UserDirectoryList,
    model = '',
    urlOverride: string | null = null,
): Promise<number[][]> {
    const config = OPENAI_VECTOR_SOURCES[source];

    const key = readSecret(directories, config.secretKey);

    if (!key) {
        console.warn('No API key found');
        throw new Error('No API key found');
    }

    const modelName = model || config.model;
    const url = urlOverride || config.url.replace('{{MODEL}}', modelName);

    if (!url) {
        throw new Error(`No API URL configured for source ${source}`);
    }

    const body = {
        input: texts,
        model: source === 'chutes' ? null : modelName,
    };

    const response = await fetch(`${url}/embeddings`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${key}`,
            ...('headers' in config ? config.headers : {}),
        },
        body: JSON.stringify(body),
    });

    if (!response.ok) {
        const text = await response.text();
        console.warn('API request failed', response.statusText, text);
        throw new Error('API request failed');
    }

    return orderedEmbeddings(await response.json(), true);
}
