type IndexedEmbedding = { index: number; embedding: number[] };

/** OpenAI-compatible servers may return the batch in a different order than the inputs. */
export function orderedEmbeddings(response: unknown, warn = false): number[][] {
    const data = (response as { data?: IndexedEmbedding[] } | null)?.data;
    if (!Array.isArray(data)) {
        if (warn) console.warn('API response was not an array');
        throw new Error('API response was not an array');
    }
    return data.sort((a, b) => a.index - b.index).map((item) => item.embedding);
}
