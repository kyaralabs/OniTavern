import moment from 'moment';
import { toast } from 'svelte-sonner';
import type { SlashCommand } from '#shared/slash-commands/SlashCommand.ts';
import { isTrueBoolean } from '#shared/strings.ts';
import { api } from './api.ts';
import type { Connection } from './connection.svelte.ts';
import { profileKey } from './connection-profiles.ts';
import { string } from './fields.ts';

export function secretCommands(connection: Connection) {
    function secret(action: 'id' | 'write' | 'rename' | 'delete' | 'read', aliases?: string[]): SlashCommand {
        return {
            name: 'secret-' + action,
            aliases,
            namedArgumentList: [],
            async callback(args, value) {
                const quiet = isTrueBoolean(String(args.quiet));
                const fail = (message: string) => {
                    if (!quiet) toast.error(message);
                    return '';
                };
                const key = string(args.key).trim() || (connection.source && profileKey(connection.baseline));
                const entries = key ? connection.keys?.[key] : undefined;
                // Like the old commands, /secret-write requires at least one existing entry.
                if (!key || !entries?.length) return fail('No saved keys found.');
                const text = String(value ?? '').trim();
                const id = action === 'rename' ? string(args.id).trim() : text;
                const active = entries.find((entry) => entry.active);
                if (action === 'id' && !id) return active?.id ?? fail('No active key.');
                const match = entries.find((entry) => entry.id === id) ?? entries.find((entry) => entry.label === id);
                if (action === 'id' && !match) return fail('Key not found.');
                const entry = match ?? active;
                if (action === 'write') {
                    if (!text && !isTrueBoolean(String(args.empty))) return fail('Enter a value for the key.');
                    const body = { key, value: text, label: string(args.label).trim() || moment().format('L LT') };
                    const saved = await connection.changeKey(key, () => api('POST /api/secrets/write', { body }));
                    if (!quiet) toast.success('Key saved.');
                    return saved.id;
                }
                if (!entry) return fail('Key not found.');
                const body = { key, id: entry.id };
                if (action === 'read') {
                    try {
                        return (await api('POST /api/secrets/find', { body })).value;
                    } catch {
                        return fail('The server could not return this key.');
                    }
                }
                if (action === 'rename') {
                    if (!text) return fail('Enter a new label.');
                    await connection.changeKey(key, () =>
                        api('POST /api/secrets/rename', { body: { ...body, label: text } }),
                    );
                } else if (action === 'delete') {
                    await connection.changeKey(key, () => api('POST /api/secrets/delete', { body }));
                } else {
                    await connection.changeKey(key, () => api('POST /api/secrets/rotate', { body }));
                }
                if (!quiet)
                    toast.success(
                        action === 'delete' ? 'Key deleted.' : action === 'rename' ? 'Key renamed.' : 'Key selected.',
                    );
                return body.id;
            },
        };
    }
    return [
        secret('id', ['secret-rotate']),
        secret('write'),
        secret('delete'),
        secret('rename'),
        secret('read', ['secret-find', 'secret-get']),
    ];
}
