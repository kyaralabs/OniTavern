import fetch from 'node-fetch';
import { getGoogleApiConfig } from '../endpoints/google.js';

/** Gets the vector for the given text from Google AI Studio */
export async function getMakerSuiteBatchVector(
    texts: string[],
    model: string,
    request: Parameters<typeof getGoogleApiConfig>[0],
): Promise<number[][]> {
    const { url, headers, apiName } = await getGoogleApiConfig(request, model, 'batchEmbedContents');

    const body = {
        requests: texts.map((text) => ({
            model: `models/${model}`,
            content: { parts: [{ text }] },
        })),
    };

    const response = await fetch(url, {
        body: JSON.stringify(body),
        method: 'POST',
        headers,
    });

    if (!response.ok) {
        const text = await response.text();
        console.warn(`${apiName} batch request failed`, response.statusText, text);
        throw new Error(`${apiName} batch request failed`);
    }

    const data = (await response.json()) as { embeddings?: { values: number[] }[] };
    if (!Array.isArray(data?.embeddings)) {
        throw new Error(`${apiName} did not return an array`);
    }

    return data.embeddings.map((embedding) => embedding.values);
}

/** Gets the vector for the given text from Google Vertex AI */
export async function getVertexBatchVector(
    texts: string[],
    model: string,
    request: Parameters<typeof getGoogleApiConfig>[0],
): Promise<number[][]> {
    const { url, headers, apiName } = await getGoogleApiConfig(request, model, 'predict');

    const body = {
        instances: texts.map((text) => ({ content: text })),
    };

    const response = await fetch(url, {
        body: JSON.stringify(body),
        method: 'POST',
        headers,
    });

    if (!response.ok) {
        const text = await response.text();
        console.warn(`${apiName} batch request failed`, response.statusText, text);
        throw new Error(`${apiName} batch request failed`);
    }

    const data = (await response.json()) as { predictions?: { embeddings: { values: number[] } }[] };
    if (!Array.isArray(data?.predictions)) {
        throw new Error(`${apiName} did not return an array`);
    }

    return data.predictions.map((p) => p.embeddings.values);
}
