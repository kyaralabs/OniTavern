import { extension_prompt_types } from '#shared/prompt-constants.js';
import { getStringHash, trimToEndSentence, trimToStartSentence } from '#shared/strings.js';
import { toast } from 'svelte-sonner';
import type { Settings } from '../../shared/contracts/settings.ts';
import { fetchAttachment } from './api.ts';
import type { ChatRows } from './chat.ts';
import { fields, string, type Fields } from './fields.ts';
import type { VectorItem } from './vector-api.ts';
import type { VectorContext, VectorSettings } from './vector-settings.ts';

export type DataBankFile = Fields & { url: string; name?: string; size?: number; created?: number };

export function fileCollectionId(url: string) {
    return 'file_' + getStringHash(url);
}

export function dataBankFiles(saved: Settings, metadata: Fields, avatar: string, source = '', includeDisabled = false) {
    const extensions = fields(saved.extension_settings);
    const disabled = extensions.disabled_attachments;
    const lists: Fields = {
        global: extensions.attachments,
        chat: metadata.attachments,
        character: fields(extensions.character_attachments)[avatar],
    };
    const files: DataBankFile[] = [];
    for (const list of source ? [lists[source]] : Object.values(lists)) {
        if (!Array.isArray(list)) continue;
        for (const file of list) {
            if (!string(file?.url)) continue;
            if (!includeDisabled && Array.isArray(disabled) && disabled.includes(file.url)) continue;
            files.push(file);
        }
    }
    return files;
}

export async function readDataBankFile(url: string, signal?: AbortSignal) {
    try {
        return await (await fetchAttachment(url, signal)).text();
    } catch {
        signal?.throwIfAborted();
        toast.warning('Could not read the Data Bank file.');
        return '';
    }
}

// The original splitter tries progressively shorter boundaries and rejoins adjacent small chunks.
export function splitChunks(text: string, size: number, settings: VectorSettings) {
    if (size <= 0) return [text];
    const delimiters = ['\n\n', '\n', ' ', ''];
    if (settings.force_chunk_delimiter) delimiters.unshift(settings.force_chunk_delimiter);
    function split(input: string, depth: number): string[] {
        const delimiter = delimiters[depth];
        const parts = input
            .split(delimiter)
            .flatMap((part) => (delimiter && part.length >= size ? split(part, depth + 1) : part));
        const chunks: string[] = [];
        for (const part of parts) {
            const last = chunks.at(-1);
            if (last !== undefined && last.length + part.length + delimiter.length <= size)
                chunks[chunks.length - 1] += delimiter + part;
            else chunks.push(part);
        }
        return chunks;
    }
    return split(text, 0);
}

async function indexFile(context: VectorContext, id: string, text: string, size: number, percent: number) {
    const { api, settings, signal } = context;
    const overlap = Math.round((size * percent) / 100);
    const half = Math.floor(overlap / 2);
    const chunks =
        settings.only_custom_boundary && settings.force_chunk_delimiter
            ? text.split(settings.force_chunk_delimiter)
            : splitChunks(text, size - Math.max(0, overlap), settings);
    const batch = settings.source === 'ollama' ? 1 : 5;
    try {
        for (let i = 0; i < chunks.length; i += batch) {
            const items = chunks.slice(i, i + batch).map((chunk, offset) => {
                const index = i + offset;
                if (overlap > 0) {
                    const previous = chunks[index - 1] ?? '';
                    const before = trimToStartSentence(previous.substring(previous.length - half));
                    const after = trimToEndSentence(chunks[index + 1]?.substring(0, half));
                    chunk = [before, chunk, after].filter(Boolean).join(' ');
                }
                return { hash: getStringHash(chunk), text: chunk, index };
            });
            await api.insert(id, items);
        }
    } catch {
        signal.throwIfAborted();
        toast.warning('Could not finish indexing the file.');
    }
}

export async function ingestDataBank(context: VectorContext, source?: string) {
    const { saved, metadata, avatar, api, settings, signal } = context;
    const ids: string[] = [];
    for (const file of dataBankFiles(saved, metadata, avatar, source)) {
        const id = fileCollectionId(file.url);
        ids.push(id);
        if ((await api.list(id)).length) continue;
        const text = await readDataBankFile(file.url, signal);
        const size = Number(file.size) > settings.size_threshold_db * 1024 ? settings.chunk_size_db : -1;
        if (text) await indexFile(context, id, text, size, settings.overlap_percent_db);
    }
    return ids;
}

function orderedText(metadata: VectorItem[]) {
    const sorted = metadata.filter((item) => item.text).sort((a, b) => a.index - b.index);
    return [...new Set(sorted.map((item) => item.text))].join('\n');
}

export function dataBankChunks(results: Record<string, { metadata: VectorItem[] }>, includeEmpty = false) {
    let text = '';
    for (const result of Object.values(results)) {
        const chunks = orderedText(result.metadata);
        if (chunks || includeEmpty) text += chunks + '\n\n';
    }
    return text;
}

export async function dataBankPrompt(context: VectorContext, chat: ChatRows, source?: string) {
    const { api, settings, signal } = context;
    try {
        const ids = await ingestDataBank(context, source);
        if (!ids.length) return '';
        const results = await api.queryMulti(
            ids,
            context.queryText(chat),
            settings.chunk_count_db,
            settings.score_threshold,
        );
        const text = dataBankChunks(results);
        return text ? context.expand(settings.file_template_db, text) : '';
    } catch {
        signal.throwIfAborted();
        toast.warning('Could not retrieve Data Bank matches.');
        return '';
    }
}

export async function processFiles(context: VectorContext, chat: ChatRows) {
    const { api, settings, signal } = context;
    if (!settings.enabled_files) return '';
    const prompt = settings.file_position_db === extension_prompt_types.NONE ? '' : await dataBankPrompt(context, chat);
    try {
        for (const row of chat) {
            const { files, fileLength } = fields(row.extra);
            if (!Array.isArray(files) || !files.length) continue;
            const text = string(row.mes);
            if (text.substring(0, Number(fileLength)).trim().length < settings.size_threshold * 1024) continue;
            // Only the prompt copy changes. The legacy query still uses the original fileLength after removal.
            row.mes = text.substring(Number(fileLength));
            const query = context.queryText(chat);
            const excerpts: string[] = [];
            for (const file of files) {
                const id = fileCollectionId(file.url);
                if (!(await api.list(id)).length) {
                    if (!file.text) continue;
                    await indexFile(context, id, file.text, settings.chunk_size, settings.overlap_percent);
                }
                const result = await api.query(id, query, settings.chunk_count);
                const excerpt = orderedText(result.metadata);
                if (excerpt) excerpts.push(excerpt);
            }
            row.mes = excerpts.join('\n\n') + '\n\n' + row.mes;
        }
    } catch {
        signal.throwIfAborted();
        toast.warning('Could not retrieve attachment matches.');
    }
    return prompt;
}
