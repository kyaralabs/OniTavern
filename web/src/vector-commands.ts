import { toast } from 'svelte-sonner';
import type { SlashCommand } from '#shared/slash-commands/SlashCommand.js';
import { returnCommandValue } from '#shared/slash-commands/returns.js';
import { isTrueBoolean } from '#shared/strings.js';
import type { CommandHost } from './command-host.ts';
import { fields } from './fields.ts';
import { dataBankChunks, dataBankFiles, dataBankPrompt, fileCollectionId, ingestDataBank } from './vector-files.ts';
import { storedVectors, vectorSettings } from './vector-settings.ts';
import { vectorContext } from './vectors.ts';

type Option = 'query' | 'max_entries' | 'score_threshold' | 'enabled_chats' | 'enabled_files' | 'enabled_world_info';

function parseOption(key: Option, raw: string) {
    if (key.startsWith('enabled_')) return isTrueBoolean(raw);
    const number = Number(raw);
    if (key === 'score_threshold') {
        if (number >= 0 && number <= 1) return number;
        toast.warning('Score threshold must be a number between 0 and 1.');
    } else {
        if (Number.isFinite(number) && number > 0) return number;
        toast.warning((key === 'query' ? 'Query messages' : 'Max entries') + ' must be a number greater than 0.');
    }
}

export function vectorCommands(host: CommandHost): SlashCommand[] {
    function context() {
        const { metadata, card, hasSpeaker } = host.solo;
        return vectorContext(host.promptSettings(), metadata, hasSpeaker ? card.avatar : '', host.signal);
    }

    function option(name: string, key: Option): SlashCommand {
        return {
            name,
            namedArgumentList: [],
            async callback(_, value) {
                const raw = String(value).trim();
                if (!raw) return String(vectorSettings(host.settings)[key]);
                const parsed = parseOption(key, raw);
                if (parsed === undefined) return '';
                const extensions = fields(host.settings.extension_settings);
                const vectors = { ...storedVectors(host.settings), [key]: parsed };
                await host.saveSettings({ ...host.settings, extension_settings: { ...extensions, vectors } });
                return String(parsed);
            },
        };
    }

    return [
        option('vector-threshold', 'score_threshold'),
        option('vector-query', 'query'),
        option('vector-max-entries', 'max_entries'),
        option('vector-chats-state', 'enabled_chats'),
        option('vector-files-state', 'enabled_files'),
        option('vector-worldinfo-state', 'enabled_world_info'),
        {
            name: 'vector-files-prompt',
            namedArgumentList: [{ name: 'source' }],
            callback({ source }) {
                const ctx = context();
                if (!ctx.settings.enabled_files) {
                    toast.warning('File vectorization is not enabled in extension settings.');
                    return '';
                }
                return dataBankPrompt(
                    ctx,
                    host.messages.filter((row) => !row.is_system),
                    String(source || ''),
                );
            },
        },
        {
            name: 'db-ingest',
            aliases: ['databank-ingest', 'data-bank-ingest'],
            namedArgumentList: [],
            async callback() {
                await ingestDataBank(context());
                return '';
            },
        },
        {
            name: 'db-purge',
            aliases: ['databank-purge', 'data-bank-purge'],
            namedArgumentList: [],
            async callback() {
                const { settings, saved, metadata, avatar, api } = context();
                if (!settings.enabled_files) return '';
                for (const file of dataBankFiles(saved, metadata, avatar)) {
                    try {
                        await api.purge(fileCollectionId(file.url));
                    } catch {
                        host.signal.throwIfAborted();
                        toast.error('Could not purge the vector index for ' + (file.name || file.url) + '.');
                    }
                }
                return '';
            },
        },
        {
            name: 'db-search',
            aliases: ['databank-search', 'data-bank-search'],
            namedArgumentList: [{ name: 'threshold' }, { name: 'count' }, { name: 'source' }, { name: 'return' }],
            async callback(args, query) {
                const ctx = context();
                const { saved, metadata, avatar, settings } = ctx;
                const source = String(args.source ?? '');
                const count = Number(args.count);
                const threshold = Number(args.threshold ?? settings.score_threshold);
                const ids = await ingestDataBank(ctx, source);
                const results = await ctx.api.queryMulti(
                    ids,
                    String(query),
                    Number.isInteger(count) && count > 0 ? count : settings.chunk_count_db,
                    Number.isNaN(threshold) ? null : Math.min(1, Math.max(0, threshold)),
                );
                if (args.return === 'chunks') return dataBankChunks(results, true);
                const files = dataBankFiles(saved, metadata, avatar, source);
                const urls = Object.keys(results).flatMap((id) => {
                    const file = files.find((item) => fileCollectionId(item.url) === id);
                    return file ? [file.url] : [];
                });
                return returnCommandValue(String(args.return ?? 'object'), urls, urls.join('\n'), host.output);
            },
        },
    ];
}
