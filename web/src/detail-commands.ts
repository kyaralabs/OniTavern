import { toast } from 'svelte-sonner';
import { regex_placement } from '#shared/regex.ts';
import type { SlashCommand } from '#shared/slash-commands/SlashCommand.ts';
import { formatReasoningBlock, notePositions, noteRoles, parseReasoningBlock } from '#shared/slash-commands/details.ts';
import { stringToRange } from '#shared/slash-commands/messages.ts';
import { isFalseBoolean, isTrueBoolean } from '#shared/strings.ts';
import { chatNote, type ChatNote } from './authors-note.ts';
import type { CommandHost } from './command-host.ts';
import { fields, string } from './fields.ts';
import { tokenCounter } from './token-counter.ts';

export function detailCommands(host: CommandHost): SlashCommand[] {
    const { solo, messages } = host;
    const { metadata } = solo;

    function note(
        name: string,
        key: keyof ChatNote,
        aliases: string[] = [],
        labels?: Record<string, number>,
    ): SlashCommand {
        return {
            name,
            aliases,
            namedArgumentList: [],
            callback(_, value) {
                if (value) {
                    const text = String(value);
                    const next = labels
                        ? labels[text.trim().toLowerCase()]
                        : key === 'note_prompt'
                          ? text
                          : Math.abs(Number(text));
                    if (key !== 'note_prompt' && !Number.isFinite(next)) {
                        toast.error('Invalid Author’s Note ' + name.slice(5) + '.');
                        return '';
                    }
                    metadata[key] = next;
                    host.changed();
                }
                const current = chatNote(solo.note, metadata)[key];
                return labels
                    ? (Object.keys(labels).find((label) => labels[label] === current) ?? '')
                    : String(current);
            },
        };
    }

    function visibility(action: string, open?: boolean): SlashCommand {
        return {
            name: 'reasoning-' + action,
            aliases: [action + '-reasoning'],
            namedArgumentList: [],
            async callback(_, value) {
                const last = messages.length - 1;
                const range = stringToRange(value || last, 0, last);
                if (range) await host.reasoningVisibility(range.start, range.end, open);
                else toast.warning('Invalid message ID or range: ' + value);
                return '';
            },
        };
    }

    function template() {
        const format = fields(solo.power.reasoning);
        const prefix = string(format.prefix ?? '<think>');
        const suffix = string(format.suffix ?? '</think>');
        if (!prefix || !suffix) {
            toast.warning('Set both the reasoning prefix and suffix.');
            return;
        }
        return { prefix, suffix, separator: string(format.separator ?? '\n') };
    }

    return [
        note('note', 'note_prompt'),
        note('note-depth', 'note_depth', ['depth']),
        note('note-frequency', 'note_interval', ['freq', 'note-freq']),
        note('note-position', 'note_position', ['pos', 'note-pos'], notePositions),
        note('note-role', 'note_role', [], noteRoles),
        visibility('collapse', false),
        visibility('expand', true),
        visibility('toggle'),
        {
            name: 'reasoning-get',
            aliases: ['get-reasoning'],
            namedArgumentList: [],
            callback(_, value) {
                const id = parseInt(String(value));
                const row = messages[Number.isNaN(id) ? messages.length - 1 : id];
                return String(fields(row?.extra).reasoning ?? '');
            },
        },
        {
            name: 'reasoning-set',
            aliases: ['set-reasoning'],
            namedArgumentList: [{ name: 'at' }, { name: 'collapse' }],
            async callback({ at, collapse }, value) {
                const id = Number.isNaN(Number(at)) ? messages.length - 1 : Number(at);
                const row = messages[id];
                if (!row) return '';
                const reasoning = String(value ?? '');
                const extra = { ...fields(row.extra) };
                if (reasoning !== extra.reasoning) delete extra.reasoning_display_text;
                row.extra = { ...extra, reasoning, reasoning_type: 'manual' };
                host.changed();
                await host.saveChat();
                const close = isTrueBoolean(String(collapse));
                if (close || isFalseBoolean(String(collapse)) || fields(solo.power.reasoning).auto_expand)
                    await host.reasoningVisibility(id, id, !close);
                return reasoning;
            },
        },
        {
            name: 'reasoning-parse',
            aliases: ['parse-reasoning'],
            namedArgumentList: [{ name: 'regex' }, { name: 'return' }, { name: 'strict' }],
            callback(args, value) {
                if (!value || typeof value !== 'string') return '';
                const config = template();
                if (!config) return value;
                const strict = !isFalseBoolean(String(args.strict));
                const parsed = parseReasoningBlock(value, config, strict, solo.power.trim_spaces !== false);
                if (args.return === 'content') return parsed?.content ?? value;
                if (!parsed) return '';
                return isFalseBoolean(String(args.regex))
                    ? parsed.reasoning
                    : host.regex().getRegexedString(parsed.reasoning, regex_placement.REASONING);
            },
        },
        {
            name: 'reasoning-format',
            aliases: ['format-reasoning'],
            namedArgumentList: [{ name: 'reasoning' }],
            callback({ reasoning }, value) {
                const config = template();
                if (!config || !reasoning) return '';
                return formatReasoningBlock(String(reasoning), String(value ?? ''), config).formatted;
            },
        },
        {
            name: 'tokens',
            namedArgumentList: [],
            callback(_, value) {
                if (typeof value !== 'string')
                    throw new Error('Unnamed argument cannot be a closure for command /tokens');
                return String(tokenCounter(solo.settings).getTokenCount(value));
            },
        },
        {
            name: 'trimtokens',
            namedArgumentList: [{ name: 'limit' }, { name: 'direction' }],
            callback({ limit, direction }, value) {
                if (!value) return '';
                const count = Number(host.resolveVariable(String(limit)));
                if (Number.isNaN(count)) return value;
                return tokenCounter(solo.settings).trimTokens(String(value), count, direction === 'start');
            },
        },
    ];
}
