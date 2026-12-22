import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { vector } from '@orama/orama/trees';
import writeFileAtomic from 'write-file-atomic';

import type { VectorItem } from '../schemas/vectors.ts';
import { isPathUnderParent } from '../util.ts';

// Keep the on-disk format so an existing collection needs neither conversion nor new embeddings.
type Entry = { id: string; metadata: VectorItem; vector: number[]; norm: number };
type Index = { version: number; metadata_config: object; items: Entry[] };
export type Match = { metadata: VectorItem; score: number };

// Orama's vector tree reads by index. Its declarations narrow the inputs to Float32Array,
// but rounding the saved numbers to float32 changes close rankings and threshold decisions.
type Values = vector.VectorTypeLike;
const magnitude = vector.getMagnitude as (values: Values, length: number) => number;
const findSimilar = vector.findSimilarVectors as (
    query: Values,
    keys: undefined,
    vectors: Map<number, [number, Values]>,
    length: number,
    threshold: number,
) => vector.SimilarVector[];

export function entry(metadata: VectorItem, values: number[]): Entry {
    return { id: randomUUID(), metadata, vector: values, norm: magnitude(values, values.length) };
}

export function search(index: Index, query: number[], topK: number): Match[] {
    const vectors = new Map<number, [number, Values]>();
    for (const [i, item] of index.items.entries()) vectors.set(i, [item.norm, item.vector]);
    const scores = new Map(findSimilar(query, undefined, vectors, query.length, -Infinity));
    // Keep insertion order on ties. Orama omits undefined cosines (e.g. zero vectors),
    // but their hashes can still appear in a single-collection result.
    return index.items
        .map(({ metadata }, i) => ({ metadata, score: scores.get(i) ?? NaN }))
        .sort((a, b) => b.score - a.score)
        .slice(0, topK);
}

export async function ensureIndex(file: string) {
    if (await fs.stat(file, { throwIfNoEntry: false })) return;
    await fs.mkdir(path.dirname(file), { recursive: true });
    await saveIndex(file, { version: 1, metadata_config: {}, items: [] });
}

// Share the budget across all users. Keep recently used indexes in order, oldest first.
const budget = 80 * 1024 * 1024;
const recent: { file: string; stamp: string; index: Index; bytes: number }[] = [];

export function forgetIndexes(folder: string) {
    for (let i = recent.length - 1; i >= 0; i--) {
        if (isPathUnderParent(folder, recent[i].file)) recent.splice(i, 1);
    }
}

function remember(file: string, stamp: string, index: Index) {
    // Doubles, up to two bytes per character and an allowance for each entry's objects.
    let bytes = 0;
    for (const { vector, metadata } of index.items) {
        const chars = metadata.text.length + String(metadata.hash).length + String(metadata.index).length;
        bytes += 8 * vector.length + 2 * chars + 512;
        if (bytes > budget) return;
    }
    recent.push({ file, stamp, index, bytes });
    while (recent.length > 32 || recent.reduce((sum, entry) => sum + entry.bytes, 0) > budget) recent.shift();
}

// Also notice files replaced or edited outside this process, including a restored backup.
async function fileStamp(file: string) {
    const stat = await fs.stat(file, { bigint: true, throwIfNoEntry: false });
    return stat && `${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
}

// Only a parse error from the saved file warrants recovery. A provider can return invalid JSON too.
export class CorruptIndex extends Error {
    file: string;
    stamp: string;

    constructor(file: string, stamp: string, cause: SyntaxError) {
        super(`Corrupt vector index at ${file}`, { cause });
        this.file = file;
        this.stamp = stamp;
    }

    async removeIfUnchanged() {
        if ((await fileStamp(this.file)) !== this.stamp) return false;
        await fs.rm(this.file);
        return true;
    }
}

export async function readIndex(file: string): Promise<Index> {
    const stamp = await fileStamp(file);
    if (!stamp) throw new Error('Vector index was removed');
    const position = recent.findIndex((entry) => entry.file === file);
    if (position >= 0) {
        const [cached] = recent.splice(position, 1);
        if (cached.stamp === stamp) {
            recent.push(cached);
            return cached.index;
        }
    }

    const data = await fs.readFile(file);
    let index: Index;
    try {
        index = JSON.parse(data.toString());
    } catch (error) {
        if (error instanceof SyntaxError) throw new CorruptIndex(file, stamp, error);
        throw error;
    }
    remember(file, stamp, index);
    return index;
}

export async function saveIndex(file: string, index: Index) {
    await writeFileAtomic(file, JSON.stringify(index));
    forgetIndexes(file);
    const stamp = await fileStamp(file);
    if (stamp) remember(file, stamp, index);
}
