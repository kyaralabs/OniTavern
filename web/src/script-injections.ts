import type { ExtensionPrompts } from '#shared/chat-completion.ts';
import {
    closureToFilter,
    injectionText,
    scriptInjection,
    SCRIPT_PROMPT_KEY,
} from '#shared/slash-commands/injections.ts';
import { returnCommandValue } from '#shared/slash-commands/returns.ts';
import type { SlashCommand } from '#shared/slash-commands/SlashCommand.ts';
import type { SlashCommandScope } from '#shared/slash-commands/SlashCommandScope.ts';
import type { beginMacros } from './chat-macros.ts';
import { commandParser } from './commands.ts';
import type { CommandHost } from './command-host.ts';
import { fields, string, type Fields, type Solo } from './solo.ts';

// Keep captured /let variables only while this chat is open. The stored filter is still plain script text.
const scopes = new WeakMap<Fields, Map<string, SlashCommandScope>>();

export function injectionCommands(host: CommandHost): SlashCommand[] {
    const { metadata } = host.solo;
    return [
        {
            name: 'inject',
            namedArgumentList: [],
            callback(args, value) {
                const { id, ephemeral, inject } = scriptInjection(args, value);
                const entries = fields(metadata.script_injects);
                if (inject.value && inject.filter) {
                    const captured = scopes.get(metadata) ?? new Map<string, SlashCommandScope>();
                    captured.set(id, args._scope);
                    scopes.set(metadata, captured);
                } else scopes.get(metadata)?.delete(id);
                if (inject.value) metadata.script_injects = { ...entries, [id]: inject };
                else {
                    delete entries[id];
                    metadata.script_injects = entries;
                }
                if (ephemeral) host.ephemeral.add(id);
                host.changed();
                return id;
            },
        },
        {
            name: 'listinjects',
            namedArgumentList: [],
            callback(args) {
                const entries = fields(metadata.script_injects);
                const printable = Object.fromEntries(Object.entries(entries).map(([id, entry]) => [id, fields(entry)]));
                return returnCommandValue(
                    String(args.return ?? 'popup-html'),
                    entries,
                    injectionText(printable),
                    host.output,
                );
            },
        },
        {
            name: 'flushinject',
            aliases: ['flushinjects'],
            namedArgumentList: [],
            callback(_, id) {
                if (!metadata.script_injects) return '';
                const entries = fields(metadata.script_injects);
                if (id) {
                    delete entries[String(id)];
                    scopes.get(metadata)?.delete(String(id));
                } else {
                    metadata.script_injects = {};
                    scopes.delete(metadata);
                }
                host.changed();
                return '';
            },
        },
    ];
}

export function restoreInjections(
    solo: Solo,
    file: string,
    binding: ReturnType<typeof beginMacros>,
    prompts: ExtensionPrompts,
    source = solo.metadata,
) {
    // Filters run with the prompt's private metadata and macro context, including during inspection.
    let parser: ReturnType<typeof commandParser> | undefined;
    for (const [id, entry] of Object.entries(fields(solo.metadata.script_injects))) {
        const { value, position, depth, scan, role, filter } = fields(entry);
        const prompt: ExtensionPrompts[string] = {
            value: string(value),
            position: Number(position),
            depth: depth === undefined ? undefined : Number(depth),
            scan: Boolean(scan),
            role: Number(role ?? 0),
        };
        if (typeof filter === 'string' && filter) {
            parser ??= commandParser(solo, file, async () => {}, binding);
            try {
                // Bind to this turn's parser. Reusing the outer command's controller would wait for
                // the very generation evaluating the filter during /trigger followed by /delay.
                const closure = parser.parse(filter);
                closure.scope.parent = scopes.get(source)?.get(id) ?? null;
                prompt.filter = closureToFilter(closure);
            } catch (error) {
                console.warn('Failed to revive filter closure for script injection', id, error);
            }
        }
        prompts[SCRIPT_PROMPT_KEY + id] = prompt;
    }
}
