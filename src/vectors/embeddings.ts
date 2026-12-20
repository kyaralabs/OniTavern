export type IndexedEmbedding<T> = { index: number; embedding: T };

export function orderedEmbeddings(response: unknown, warn = false): number[][] {
    const data = (response as { data?: IndexedEmbedding<number[]>[] } | null)?.data;
    if (!Array.isArray(data)) {
        if (warn) console.warn('API response was not an array');
        throw new Error('API response was not an array');
    }
    return sortEmbeddings(data);
}

/** OpenAI-compatible servers may return the batch in a different order than the inputs. */
export function sortEmbeddings<T>(data: IndexedEmbedding<T>[]): T[] {
    return data.sort((a, b) => a.index - b.index).map((item) => item.embedding);
}
