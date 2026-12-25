import { toast } from 'svelte-sonner';
import type { GenerationInterceptor } from '#shared/generation.ts';
import { substituteParams } from '#shared/macros/macro-system.ts';
import { getStringHash } from '#shared/strings.ts';
import type { Settings } from '../../shared/contracts/settings.ts';
import type { ChatRows, Target } from './chat.ts';
import { withDisplayMacros } from './chat-macros.ts';
import { loadCommandChat } from './commands.ts';
import type { Connection } from './connection.svelte.ts';
import type { injections } from './injections.ts';
import type { Lore } from './lore.ts';
import { noticeOnce } from './notice.ts';
import { splitReasoning } from './reasoning.ts';
import { chatRegex, fields, string, type Fields, type Solo } from './solo.ts';
import { vectorApi, type VectorItem } from './vector-api.ts';
import { processFiles, splitChunks } from './vector-files.ts';
import { vectorSettings, vectorsEnabled, type VectorContext } from './vector-settings.ts';

function collapse(text: string) {
    return text.replace(/\n+/g, '\n').trim();
}

function messagesForQuery(chat: ChatRows, count: number) {
    return chat
        .map((row, index) => {
            const withoutFiles = string(row.mes)
                .substring(Number(fields(row.extra).fileLength))
                .trim();
            const text = substituteParams(withoutFiles);
            return { text, hash: getStringHash(substituteParams(withoutFiles)), index };
        })
        .filter((row) => row.text)
        .reverse()
        .slice(0, count);
}

function joined(items: VectorItem[]) {
    return collapse(items.map((item) => item.text).join('\n'));
}

export function vectorContext(saved: Settings, metadata: Fields, avatar: string, signal: AbortSignal): VectorContext {
    const settings = vectorSettings(saved);
    return {
        saved,
        settings,
        metadata,
        avatar,
        signal,
        api: vectorApi(saved, signal),
        queryText(chat) {
            signal.throwIfAborted();
            return joined(messagesForQuery(chat, settings.query));
        },
        expand(template, text) {
            signal.throwIfAborted();
            return substituteParams(template, { dynamicMacros: { text } });
        },
    };
}

// Skip retrieval before it replaces file text with excerpts from an unavailable index.
function hasSource(context: VectorContext) {
    if (context.settings.source) return true;
    noticeOnce('Vector search is unavailable because no source is configured. Attached files keep their full text.');
    return false;
}

async function indexChanges(api: VectorContext['api'], id: string, items: VectorItem[]) {
    const previous = new Set(await api.list(id));
    const hashes = new Set(items.map((item) => item.hash));
    return {
        added: items.filter((item) => !previous.has(item.hash)),
        removed: Array.from(previous).filter((hash) => !hashes.has(hash)),
    };
}

async function activateLore(context: VectorContext, chat: ChatRows, lore: Lore) {
    const { api, settings } = context;
    const worlds = new Map<string, VectorItem[]>();
    for (const entry of lore.entries) {
        if (!entry.world || entry.disable || !entry.content || !(entry.vectorized || settings.enabled_for_all))
            continue;
        const id = 'world_' + getStringHash(entry.world);
        const items = worlds.get(id) ?? [];
        items.push({ hash: getStringHash(entry.content), text: entry.content, index: entry.uid });
        worlds.set(id, items);
    }
    if (!worlds.size) return;
    for (const [id, items] of worlds) {
        const { added, removed } = await indexChanges(api, id, items);
        if (added.length) await api.insert(id, added);
        if (removed.length) await api.delete(id, removed);
    }
    const query = context.queryText(chat);
    if (!query) return;
    const results = await api.queryMulti([...worlds.keys()], query, settings.max_entries);
    const matches = new Set(Object.values(results).flatMap((result) => result.hashes));
    // The scanner still applies disabled entries, filters, timing and budget in the normal scan order.
    for (const entry of lore.entries) {
        if (matches.has(getStringHash(entry.content))) lore.forced.set(entry.world + '.' + entry.uid, entry);
    }
}

// Match the existing per-page cache. Both indexing and query summaries use the original message hash.
const summaries = new Map<number, string>();
const skipped = new Set<number>();

export async function syncChat(
    saved: Settings,
    metadata: Fields,
    messages: ChatRows,
    target: Target,
    connection: Connection,
    signal: AbortSignal,
) {
    const { file } = target;
    const context = vectorContext(saved, metadata, target.avatar ?? '', signal);
    const { settings, api } = context;
    if (!hasSource(context)) return;
    const solo = await loadCommandChat(target, saved, metadata, connection.models, signal);
    signal.throwIfAborted();
    const items = withDisplayMacros(solo, messages, file, () =>
        messages.flatMap((row, index) => {
            if (row.is_system && !settings.keep_hidden) return [];
            const text = string(row.mes);
            return [{ text: substituteParams(text), hash: getStringHash(substituteParams(text)), index }];
        }),
    );
    const { added, removed } = await indexChanges(api, file, items);
    // Like the original debounced worker, add at most five new messages per edit or turn.
    const batch = added.filter((item) => !skipped.has(item.hash)).slice(0, 5);
    if (settings.summarize && batch.length) {
        const failed = await summarize(context, { ...solo, regex: chatRegex(solo, saved) }, batch);
        for (const hash of failed) skipped.add(hash);
    }
    const chunks = batch
        .filter((item) => !skipped.has(item.hash))
        .flatMap((item) =>
            splitChunks(item.text, settings.message_chunk_size, settings).map((text) => ({ ...item, text })),
        );
    if (chunks.length) {
        try {
            await api.insert(file, chunks);
        } catch {
            signal.throwIfAborted();
            // Let later batches progress, even if a provider repeatedly rejects one message.
            for (const item of batch) skipped.add(item.hash);
            toast.warning('Could not index some chat messages. Reload to retry on the next change.');
        }
    }
    if (removed.length) await api.delete(file, removed);
}

async function summarize(context: VectorContext, solo: Solo, items: VectorItem[]) {
    const { settings, signal } = context;
    const failed = new Set<number>();
    for (const item of items) {
        if (item.text.length < settings.summary_threshold) continue;
        const cached = summaries.get(item.hash);
        if (cached) {
            item.text = cached;
            continue;
        }
        const { rawGeneration } = await import('./generation.ts');
        const attempts = Math.max(1, Number(settings.summary_retries) || 1);
        for (let i = 0; i < attempts; i++) {
            try {
                const reply = await rawGeneration(solo, signal, {
                    prompt: item.text,
                    system: settings.summary_prompt,
                    trim: true,
                    prefill: '',
                    length: 0,
                    stop: [],
                });
                item.text = splitReasoning(solo.power, reply)?.content ?? reply;
                summaries.set(item.hash, item.text);
                break;
            } catch {
                signal.throwIfAborted();
                if (i + 1 >= attempts) failed.add(item.hash);
            }
        }
    }
    return failed;
}

async function recall(context: VectorContext, solo: Solo, file: string, chat: ChatRows) {
    const { settings, signal, api } = context;
    const protect = Math.max(0, settings.protect);
    if (!file || chat.length < protect) return '';
    signal.throwIfAborted();
    const items = messagesForQuery(chat, settings.query);
    if (settings.summarize && settings.summarize_sent) await summarize(context, solo, items);
    const text = joined(items);
    if (!text) return '';
    const { hashes } = await api.query(file, text, settings.insert + protect);
    signal.throwIfAborted();
    const remaining = new Set(hashes);
    const matches: { row: ChatRows[number]; rank: number }[] = [];
    for (const row of chat.slice(0, chat.length - protect)) {
        if (!row.mes) continue;
        const hash = getStringHash(substituteParams(string(row.mes)));
        if (remaining.delete(hash)) matches.push({ row, rank: hashes.indexOf(hash) });
    }
    // Move the best hits to the end of the memory prompt, once per hash.
    const selected = matches
        .sort((a, b) => a.rank - b.rank)
        .slice(0, settings.insert)
        .reverse();
    if (!selected.length) return '';
    const excerpts = selected.map(({ row }) => {
        chat.splice(chat.indexOf(row), 1);
        return collapse(row.name + ': ' + row.mes);
    });
    return context.expand(settings.template, excerpts.join('\n\n'));
}

export function vectorInterceptors(
    saved: Settings,
    solo: Solo,
    file: string,
    lore: Lore,
    prompts: ReturnType<typeof injections>,
    signal: AbortSignal,
): GenerationInterceptor[] {
    if (!vectorsEnabled(saved)) return [];
    const context = vectorContext(saved, solo.metadata, solo.card.avatar, signal);
    const { settings: v } = context;
    if (!v.enabled_files && !v.enabled_chats && !v.enabled_world_info) return [];
    if (!hasSource(context)) return [];
    return [
        {
            name: 'vectors',
            async run(chat, _size, abort, type) {
                if (type === 'quiet') return;
                try {
                    const files = await processFiles(context, chat);
                    if (files)
                        prompts.setExtensionPrompt(
                            '4_vectors_data_bank',
                            files,
                            v.file_position_db,
                            v.file_depth_db,
                            v.include_wi,
                            v.file_depth_role_db,
                        );
                    if (v.enabled_world_info) await activateLore(context, chat, lore);
                    // A temporary chat has no collection, even though its tab has a display name.
                    if (v.enabled_chats && (solo.card.avatar || solo.groupContext)) {
                        const memory = await recall(context, solo, file, chat);
                        if (memory) prompts.setExtensionPrompt('3_vectors', memory, v.position, v.depth, v.include_wi);
                    }
                } catch {
                    if (signal.aborted) abort(true);
                    else toast.warning('Could not retrieve vector matches. Continuing with the current chat.');
                }
            },
        },
    ];
}
