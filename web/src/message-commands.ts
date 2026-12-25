import { toast } from 'svelte-sonner';
import { regex_placement } from '#shared/regex.js';
import {
    characterAvatar,
    commentName,
    getMessageDeletionStartId,
    getMessages,
    manualMessage,
    manualSwipe,
    messageBias,
    messageIndex,
    messageRole,
    narratorName,
    removeMacros,
    stringToRange,
} from '#shared/slash-commands/messages.js';
import { returnCommandValue } from '#shared/slash-commands/returns.js';
import type { NamedArguments, NamedArgumentsCapture, SlashCommand } from '#shared/slash-commands/SlashCommand.js';
import { isTrueBoolean } from '#shared/strings.js';
import type { ChatRows } from './chat.ts';
import type { CommandHost } from './command-host.ts';
import { fields, string } from './fields.ts';
import { userMessage } from './solo-prompt.ts';
import { selectSwipe, swipeIndex, syncSwipe } from './swipes.ts';
import { tokenCounter } from './token-counter.ts';
import { uploadAttachments } from './upload.ts';

type Row = ChatRows[number];
type Sender = 'send' | 'sendas' | 'sys' | 'comment';
type SendOptions = NamedArgumentsCapture;

async function biasFor(text: string) {
    if (!text.includes('{{')) return '';
    return messageBias((await import('handlebars')).default, text);
}

export function findPersona({ solo }: CommandHost, name: string) {
    const personas = Object.entries(fields(solo.power.personas)).map(([avatar, value]) => ({
        avatar,
        name: string(value),
    }));
    const normalize = (value: string) =>
        value
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase();
    const matches = personas.filter(
        (persona) => !name || persona.avatar === name || normalize(persona.name) === normalize(name),
    );
    return matches.find((p) => p.avatar === solo.userAvatar) ?? matches.find((p) => p.avatar === name) ?? matches[0];
}

async function makeUserMessage(host: CommandHost, args: SendOptions, text: string, compact: boolean) {
    const { solo, files, signal } = host;
    const name1 = 'name' in args ? String(args.name || '') : solo.name1;
    const userAvatar = ('name' in args && findPersona(host, name1)?.avatar) || solo.userAvatar;
    const speaker = { ...solo, name1, userAvatar, regex: host.regex() };
    const bias = await biasFor(text);
    const uploads = await uploadAttachments(files, solo.name2, signal);
    signal.throwIfAborted();
    const row = userMessage(speaker, text, uploads, tokenCounter(solo.settings));
    const extra = fields(row.extra);
    extra.isSmallSys = compact;
    if (bias) {
        extra.bias = bias;
        row.mes = removeMacros(string(row.mes));
    }
    if (files.length) host.files = [];
    return row;
}

async function makeCharacterMessage(host: CommandHost, args: SendOptions, text: string, compact: boolean) {
    const { solo } = host;
    const name = string(args.name).trim() || solo.name2;
    const mes = host.regex().getRegexedString(text, regex_placement.SLASH_COMMAND, { characterOverride: name });
    const character = await host.findCharacter(name);
    const portrait = args.avatar ? await host.findCharacter(String(args.avatar)) : character;
    if (args.avatar && !portrait) {
        toast.warning(`Character for avatar ${args.avatar} not found`);
        return;
    }
    const avatar = characterAvatar(portrait?.avatar, solo.groupContext ? undefined : solo.card.avatar);
    return manualMessage(
        'sendas',
        character?.name || name || portrait?.name || '',
        mes,
        compact,
        await biasFor(mes),
        avatar,
    );
}

// The old renderer initializes swipes on non-compact, non-user messages,
// including user messages converted to a different role.
function withInitialSwipe(row: Row): Row {
    if (row.is_user || fields(row.extra).isSmallSys || Array.isArray(row.swipes)) return row;
    return syncSwipe({ ...row, swipes: [row.mes] });
}

export async function sendCommandMessage(host: CommandHost, kind: Sender, args: SendOptions, text: string) {
    const { solo, messages } = host;
    const compact = isTrueBoolean(String(args.compact));
    let row: Row;
    if (kind === 'send') {
        row = await makeUserMessage(host, args, text.trim(), compact);
    } else if (kind === 'sendas') {
        const message = await makeCharacterMessage(host, args, text.trim(), compact);
        if (!message) return '';
        row = message;
    } else if (kind === 'sys') {
        const name = String(args.name ?? (solo.metadata.narrator_name || narratorName));
        row = manualMessage(kind, name, text, compact, await biasFor(text));
    } else {
        row = manualMessage(kind, commentName, text, compact);
    }
    host.signal.throwIfAborted();
    const at = messageIndex(args.at, messages.length);
    const insert = at >= 0 && at <= messages.length;
    // An explicit insertion returns the pre-render object because it reloads the chat.
    const displayed = withInitialSwipe(row);
    messages.splice(insert ? at : messages.length, 0, displayed);
    solo.metadata.tainted = true;
    host.changed();
    if (kind !== 'sendas' || displayed.mes !== '...')
        await host.automate(kind === 'sendas' ? 'executeOnAi' : 'executeOnUser');
    return returnCommandValue(String(args.return ?? 'none'), insert ? row : displayed, string(row.mes), host.output);
}

async function renameMessage(host: CommandHost, row: Row, name: string) {
    const persona = row.is_user ? findPersona(host, name) : undefined;
    const character = row.is_user ? undefined : await host.findCharacter(name);
    const speaker = persona?.name ?? character?.name ?? name;
    const portrait = persona
        ? {
              original_avatar: persona.avatar,
              force_avatar: '/thumbnail?type=persona&file=' + encodeURIComponent(persona.avatar),
          }
        : characterAvatar(character?.avatar, host.solo.groupContext ? '' : host.solo.card.avatar);
    Object.assign(row, { name: speaker, ...portrait });
    host.changed();
    return speaker;
}

function switchTo(host: CommandHost, row: Row, id: number) {
    const { power, settings, metadata } = host.solo;
    const selected = selectSwipe(row, id, !metadata.tainted && host.messages.length === 1);
    if (power.message_token_count_enabled) {
        const extra = fields(selected.extra);
        const text = string(extra.reasoning) + string(selected.mes);
        selected.extra = { ...extra, token_count: tokenCounter(settings).getTokenCount(text) };
    }
    return selected;
}

async function addSwipe(host: CommandHost, text: string, activate: boolean) {
    const { messages } = host;
    const row = messages.at(-1);
    if (!row || row.is_user || row.is_system) {
        toast.warning(
            !row ? 'No messages to add swipes to.' : `Can't add swipes to ${row.is_user ? 'user' : 'system'} messages.`,
        );
        return '';
    }
    const swipes: unknown[] = Array.isArray(row.swipes) ? [...row.swipes] : [row.mes];
    const info: ChatRows = Array.isArray(row.swipe_info) ? [...row.swipe_info] : swipes.map(() => ({}));
    const id = swipes.push(text) - 1;
    info.push(manualSwipe(await biasFor(text)));
    const updated = { ...row, swipe_id: swipeIndex(row), swipes, swipe_info: info };
    messages[messages.length - 1] = activate ? switchTo(host, updated, id) : updated;
    host.changed();
    return String(id);
}

function deleteSwipe(host: CommandHost, value: string) {
    const { messages } = host;
    const row = messages.at(-1);
    if (!row || !Array.isArray(row.swipes) || row.swipes.length <= 1) {
        toast.warning(
            Array.isArray(row?.swipes) && row.swipes.length
                ? "Can't delete the last swipe."
                : 'No messages to delete swipes from.',
        );
        return 'undefined';
    }
    const current = swipeIndex(row);
    const id = value && !Number.isNaN(Number(value)) ? Number(value) - 1 : current;
    if (!Number.isInteger(id) || id < 0 || id >= row.swipes.length) {
        toast.warning('Invalid swipe ID.');
        return 'undefined';
    }
    // Switch before removing the active swipe, so the adjacent swipe keeps its own metadata.
    const adjacent = id + 1 < row.swipes.length ? id + 1 : id - 1;
    const selected = id === current ? switchTo(host, row, adjacent) : row;
    const index = swipeIndex(selected);
    const next = index > id ? index - 1 : index;
    if (Array.isArray(selected.swipes)) selected.swipes.splice(id, 1);
    if (Array.isArray(selected.swipe_info)) selected.swipe_info.splice(id, 1);
    selected.swipe_id = next;
    messages[messages.length - 1] = selected;
    host.solo.metadata.tainted = true;
    host.changed();
    return String(next);
}

export function messageCommands(host: CommandHost): SlashCommand[] {
    const { messages, solo } = host;
    function command(name: string, callback: SlashCommand['callback'], aliases?: string[]): SlashCommand {
        return { name, callback, aliases, namedArgumentList: [] };
    }
    function send(kind: Sender, aliases?: string[]) {
        return {
            ...command(kind, (args, value) => sendCommandMessage(host, kind, args, String(value ?? '')), aliases),
            rawQuotes: true,
        };
    }
    function edit(name: 'message-name' | 'message-role') {
        return command(name, async (args, value) => {
            const index = messageIndex(args.at ?? messages.length - 1, messages.length);
            const row = messages[index];
            if (!row) {
                toast.warning('No message found at the specified index.');
                return '';
            }
            if (name === 'message-name') {
                const speaker = String(value ?? '').trim();
                return speaker ? renameMessage(host, row, speaker) : string(row.name);
            }
            const result = messageRole(row, value);
            if (result.changed) {
                messages[index] = withInitialSwipe(row);
                host.changed();
            }
            return result.role;
        });
    }
    function visibility(hidden: boolean) {
        return command(hidden ? 'hide' : 'unhide', (args, value) => {
            const range = stringToRange(value || messages.length - 1, 0, messages.length - 1);
            if (!range) return '';
            const name = String(args.name ?? '').trim();
            for (const row of messages.slice(range.start, range.end + 1)) {
                if (!name || row.name === name) row.is_system = hidden;
            }
            host.changed();
            return '';
        });
    }
    function cut(args: NamedArguments, value: unknown, interactive = false) {
        const range = stringToRange(value, 0, messages.length - 1);
        if (!range) {
            toast.warning('Must provide a Message ID or a range to cut.');
            return '';
        }
        const tools = args.toolcalls === undefined || isTrueBoolean(String(args.toolcalls));
        const first = getMessageDeletionStartId(messages, range.start, tools, interactive ? range.start : range.end);
        const removed = messages.splice(first, range.end - first + 1);
        solo.metadata.tainted = true;
        host.changed();
        return removed
            .slice(range.start - first)
            .map((row) => string(row.mes) + '\n')
            .join('');
    }
    return [
        send('send'),
        send('sendas'),
        send('sys', ['nar']),
        send('comment'),
        command('sysname', (_, value) => {
            const name = String(value || narratorName);
            solo.metadata.narrator_name = name;
            host.changed();
            toast.info('System narrator name set to ' + name);
            return '';
        }),
        edit('message-name'),
        edit('message-role'),
        visibility(true),
        visibility(false),
        command('messages', (args, value) => getMessages(messages, args, value), ['message']),
        command(
            'delname',
            async (_, value) => {
                if (!value) return '';
                const name = (await host.findCharacter(String(value)))?.name || value;
                const count = messages.length;
                for (let i = count - 1; i >= 0; i--) {
                    if (messages[i].name === name) messages.splice(i, 1);
                }
                if (count !== messages.length) {
                    host.changed();
                    toast.info(`Deleted ${count - messages.length} messages from ${name}`);
                }
                return '';
            },
            ['cancel'],
        ),
        command('cut', cut),
        command(
            'del',
            async (args, value) => {
                if (!value) {
                    const start = await host.deleteFrom();
                    if (start !== undefined) cut(args, start + '-' + (messages.length - 1), true);
                    return '';
                }
                const count = Number(value);
                if (Number.isNaN(count)) toast.warning('Must enter a number or nothing.');
                else if (count > messages.length) toast.warning(`Cannot delete more than ${messages.length} messages.`);
                else if (count >= 1) return cut(args, messages.length - count + '-' + (messages.length - 1));
                return '';
            },
            ['delete', 'delmode'],
        ),
        command('addswipe', (args, value) => addSwipe(host, String(value), isTrueBoolean(String(args.switch))), [
            'swipeadd',
        ]),
        command('delswipe', (_, value) => deleteSwipe(host, String(value)), ['swipedel']),
        command('getchatname', () => host.file),
        command('setinput', (_, value) => {
            host.setInput(String(value || ''));
            return value;
        }),
        command('forcesave', async () => {
            await host.forceSave();
            toast.success('Chat and settings saved.');
            return '';
        }),
    ];
}
