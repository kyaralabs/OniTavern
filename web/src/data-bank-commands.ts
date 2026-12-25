import { toast } from 'svelte-sonner';
import type { NamedArguments, SlashCommand } from '#shared/slash-commands/SlashCommand.ts';
import { api } from './api.ts';
import type { CommandHost } from './command-host.ts';
import type { Connection } from './connection.svelte.ts';
import { fields, string, type Fields } from './fields.ts';
import { uploadAttachments } from './upload.ts';
import { vectorApi } from './vector-api.ts';
import { dataBankFiles, fileCollectionId, readDataBankFile, type DataBankFile } from './vector-files.ts';
import { vectorsEnabled, vectorSettings } from './vector-settings.ts';

type Source = 'chat' | 'global' | 'character';

function source(value: unknown) {
    return value === 'global' || value === 'character' || value === 'chat' ? value : '';
}

export function dataBankCommands(host: CommandHost, connection: Connection): SlashCommand[] {
    const { metadata } = host.solo;
    const avatar = () => (host.solo.hasSpeaker ? host.solo.card.avatar : '');
    const files = (scope = '') => dataBankFiles(host.settings, metadata, avatar(), scope, true);
    const extensions = () => fields(host.settings.extension_settings);
    const save = (changes: Fields) =>
        host.saveSettings({ ...host.settings, extension_settings: { ...extensions(), ...changes } });
    function disabled() {
        const urls = extensions().disabled_attachments;
        return Array.isArray(urls) ? urls : [];
    }

    function find(scope: string, ...keys: unknown[]) {
        const list = files(scope);
        for (const key of keys) {
            if (!key) continue;
            const value = String(key).trim().toLowerCase();
            const match =
                list.find((file) => file.url.trim().toLowerCase() === value) ??
                list.find((file) => string(file.name).trim().toLowerCase() === value);
            if (match) return match;
        }
        toast.warning('Attachment not found.');
    }

    async function toggle(scope: string, key: unknown, off: boolean) {
        const file = find(scope, key);
        const urls = disabled();
        if (file && urls.includes(file.url) !== off) {
            await save({ disabled_attachments: off ? [...urls, file.url] : urls.filter((url) => url !== file.url) });
        }
        return '';
    }

    async function change(scope: Source, previous?: DataBankFile, replacement?: DataBankFile) {
        const characters = fields(extensions().character_attachments);
        const original =
            scope === 'character'
                ? characters[avatar()]
                : scope === 'global'
                  ? extensions().attachments
                  : metadata.attachments;
        // Copy the original array, including entries unknown to the file picker.
        const list = Array.isArray(original) ? [...original] : [];
        if (previous) {
            const index = list.indexOf(previous);
            if (index < 0) throw new Error('The attachment list changed. Please try again.');
            list.splice(index, 1);
        }
        if (replacement) list.push(replacement);
        const urls = disabled();
        const wasDisabled = previous && urls.includes(previous.url);
        // A lost response can mean the chat already points at the new file.
        // Keep both versions until the writer confirms the save, including on Retry.
        async function retireOriginal() {
            if (!previous) return;
            try {
                if (scope === 'chat' && wasDisabled) {
                    // Preferences can change while the user is waiting to retry the chat save.
                    host.settings = connection.settings ?? host.settings;
                    await save({ disabled_attachments: disabled().filter((url) => url !== previous.url) });
                }
                await api('POST /api/files/delete', { body: { path: previous.url } });
                if (vectorsEnabled(host.settings) && vectorSettings(host.settings).enabled_files)
                    await vectorApi(host.settings).purge(fileCollectionId(previous.url));
            } catch {
                toast.warning('Data Bank saved, but the old file or its index could not be removed.');
            }
        }
        if (scope === 'chat') {
            if (wasDisabled && replacement) await save({ disabled_attachments: [...urls, replacement.url] });
            metadata.attachments = list;
            host.changed();
            await host.saveChat(retireOriginal);
        } else {
            const changes: Fields = {};
            if (wasDisabled) {
                const updated = urls.filter((url) => url !== previous.url);
                if (replacement) updated.push(replacement.url);
                changes.disabled_attachments = updated;
            }
            if (scope === 'global') changes.attachments = list;
            else changes.character_attachments = { ...characters, [avatar()]: list };
            await save(changes);
            await retireOriginal();
        }
    }

    async function upload(args: NamedArguments, text: string, update: boolean) {
        const scope = source(args.source) || 'chat';
        if (scope === 'character' && !avatar()) {
            toast.warning('Open a character chat first.');
            return '';
        }
        const previous = update ? find(scope, args.url, args.name) : undefined;
        if (update && !previous) return '';
        const name = previous?.name || string(args.name) || new Date().toLocaleString();
        // The name is a display label. Script content stays plain text even for labels ending in .pdf or .md.
        const file = new File([text], 'attachment.txt', { type: 'text/plain' });
        let replacement: DataBankFile;
        try {
            const { extra } = await uploadAttachments([file], '', host.signal);
            const uploaded = extra.files?.[0];
            if (!uploaded) throw new Error('No file returned.');
            // Existing Data Bank thresholds use the padded size of the base64 payload.
            replacement = { ...previous, ...uploaded, name, size: Math.ceil(file.size / 3) * 3 };
            delete replacement.text;
        } catch {
            host.signal.throwIfAborted();
            toast.error('Could not upload file.');
            return '';
        }
        host.signal.throwIfAborted();
        await change(scope, previous, replacement);
        return replacement.url;
    }

    function command(suffix: string, args: string[], callback: SlashCommand['callback']): SlashCommand {
        return {
            name: 'db' + suffix,
            aliases: ['databank' + suffix, 'data-bank' + suffix],
            namedArgumentList: args.map((name) => ({ name })),
            callback,
        };
    }
    return [
        command('', [], async () => {
            const urls = disabled();
            const rows = ['global', 'chat', 'character'].flatMap((scope) =>
                files(scope).map(
                    (file) => `${scope} · ${file.name || file.url}${urls.includes(file.url) ? ' (disabled)' : ''}`,
                ),
            );
            await host.output('popup', 'Data Bank\n\n' + (rows.join('\n') || 'No attachments.'), false);
            return '';
        }),
        command('-list', ['source', 'field'], (args) =>
            JSON.stringify(files(source(args.source)).map((file) => (args.field === 'name' ? file.name : file.url))),
        ),
        command('-get', ['source'], (args, value) => {
            if (!value) {
                toast.warning('No attachment name or URL provided.');
                return '';
            }
            const file = find(source(args.source), value);
            return file ? readDataBankFile(file.url, host.signal) : '';
        }),
        command('-add', ['source', 'name'], (args, value) => upload(args, String(value), false)),
        command('-update', ['source', 'name', 'url'], (args, value) => upload(args, String(value), true)),
        command('-disable', ['source'], (args, key) => toggle(source(args.source), key, true)),
        command('-enable', ['source'], (args, key) => toggle(source(args.source), key, false)),
        command('-delete', ['source'], async (args, value) => {
            const scope = source(args.source) || 'chat';
            const previous = find(scope, value);
            if (previous) await change(scope, previous);
            return '';
        }),
    ];
}
