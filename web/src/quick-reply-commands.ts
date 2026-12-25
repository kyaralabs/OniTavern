import { toast } from 'svelte-sonner';
import type { NamedArguments, SlashCommand, UnnamedArguments } from '#shared/slash-commands/SlashCommand.ts';
import { SlashCommandClosure } from '#shared/slash-commands/SlashCommandClosure.ts';
import { isTrueBoolean } from '#shared/strings.ts';
import type { ChatSession } from './chat-session.svelte.ts';
import type { CommandHost } from './command-host.ts';
import type { prepareCommands } from './commands.ts';
import type { Connection } from './connection.svelte.ts';
import { string } from './fields.ts';
import {
    activeSets,
    addReply,
    chatConfig,
    deleteSet,
    newSet,
    quickSettings,
    replyJson,
    saveSet,
    withQuickSettings,
    type QuickReply,
    type QuickReplyAction,
} from './quick-replies.ts';

export function findQuickReply(
    name: string,
    connection: Connection,
    chat: ChatSession,
    avatar?: string,
): QuickReplyAction {
    // An active label (including a dot in its name) wins over a qualified set.label.
    for (const { set } of activeSets(connection, chat, avatar)) {
        const reply = set.qrList.find((item) => item.label === name);
        if (reply) return { set, reply };
    }
    const [setName, ...parts] = name.split('.');
    const label = parts.join('.');
    const set = connection.quickReplies.find((item) => item.name === setName);
    const reply = set?.qrList.find((item) => item.label === label);
    if (set && reply) return { set, reply };
    throw new Error(`No Quick Reply found for "${name}".`);
}

const flags = {
    showlabel: 'showLabel',
    hidden: 'isHidden',
    startup: 'executeOnStartup',
    user: 'executeOnUser',
    bot: 'executeOnAi',
    load: 'executeOnChatChange',
    new: 'executeOnNewChat',
    group: 'executeOnGroupMemberDraft',
    generation: 'executeBeforeGeneration',
} as const;

function updateReply(reply: QuickReply, args: NamedArguments, message: string) {
    if (args.icon !== undefined) reply.icon = string(args.icon);
    if (args.title !== undefined) reply.title = string(args.title);
    if (message.trim()) reply.message = message;
    // The old command clears this field even when an update omits automationId.
    reply.automationId = string(args.automationId);
    for (const [arg, field] of Object.entries(flags)) {
        if (args[arg] !== undefined) reply[field] = isTrueBoolean(string(args[arg]));
    }
}

export function quickReplyCommands(
    host: CommandHost,
    connection: Connection,
    chat: ChatSession,
    run: ReturnType<typeof prepareCommands>,
    execute: (action: QuickReplyAction, args?: NamedArguments) => Promise<UnnamedArguments>,
): SlashCommand[] {
    function lookup(name: string, creating = false) {
        const set = connection.quickReplies.find((item) => item.name === name);
        if (!set && !creating) toast.error(`No Quick Reply set named "${name}".`);
        return set;
    }

    function assign(local: boolean, mode: '' | '-on' | '-off'): SlashCommand {
        return {
            name: (local ? 'qr-chat-set' : 'qr-set') + mode,
            namedArgumentList: [{ name: 'visible' }],
            async callback(args, value) {
                const set = lookup(String(value));
                if (!set) return '';
                const settings = quickSettings(host.settings);
                const config = local ? chatConfig(chat, true) : settings.config;
                const setList = [...config.setList];
                const index = setList.findIndex((link) => link.set === set.name);
                if (index < 0 && mode !== '-off')
                    setList.push({ set: set.name, isVisible: isTrueBoolean(String(args.visible ?? 'true')) });
                else if (index >= 0 && mode !== '-on') setList.splice(index, 1);
                else return '';
                const next = { ...config, setList };
                if (local) {
                    host.solo.metadata.quickReply = next;
                    if (run.writes) run.writes.local = true;
                } else await host.saveSettings(withQuickSettings(host.settings, { ...settings, config: next }));
                return '';
            },
        };
    }

    function setCommand(action: 'create' | 'update' | 'delete'): SlashCommand {
        return {
            name: 'qr-set-' + action,
            aliases: ['qr-preset' + (action === 'create' ? 'add' : action)],
            namedArgumentList: [],
            async callback(args, value) {
                const name = String(action === 'delete' ? value : (args.name ?? value));
                const previous = lookup(name, action === 'create');
                const set = action === 'create' ? newSet(name) : previous;
                if (!set) return '';
                if (action === 'delete') {
                    await deleteSet(connection, set);
                } else {
                    // Both commands reset omitted flags. Create replaces any existing set of that name.
                    await saveSet(
                        connection,
                        {
                            ...set,
                            disableSend: isTrueBoolean(string(args.nosend)),
                            placeBeforeInput: isTrueBoolean(string(args.before)),
                            injectInput: isTrueBoolean(string(args.inject)),
                        },
                        previous,
                    );
                }
                return '';
            },
        };
    }

    function replyCommand(
        action: 'create' | 'update' | 'delete' | 'get' | 'contextadd' | 'contextdel' | 'contextclear',
    ): SlashCommand {
        return {
            name: 'qr-' + action,
            namedArgumentList: [],
            async callback(args, value) {
                const previous = lookup(string(args.set));
                if (!previous) return '';
                const set = action === 'get' ? previous : structuredClone(previous);
                const text = String(value);
                if (action === 'create') {
                    const reply = addReply(set);
                    reply.icon = string(args.icon);
                    reply.label = string(args.label);
                    updateReply(reply, args, text);
                } else {
                    const label = args.label ?? (action === 'delete' || action === 'contextclear' ? text : '');
                    const reply = set.qrList.find((item) =>
                        args.id !== undefined ? item.id === Number(args.id) : item.label === label,
                    );
                    if (!reply || (action === 'get' && !args.id && !args.label)) {
                        toast.error('Choose an existing Quick Reply by label or ID.');
                        return '';
                    }
                    if (action === 'get') return replyJson(reply);
                    if (action === 'delete') set.qrList.splice(set.qrList.indexOf(reply), 1);
                    else if (action === 'update') {
                        if (args.newlabel !== undefined) reply.label = string(args.newlabel);
                        updateReply(reply, args, text);
                    } else if (action === 'contextclear') reply.contextList = [];
                    else {
                        if (!lookup(text)) return '';
                        if (action === 'contextadd')
                            reply.contextList.push({ set: text, isChained: isTrueBoolean(string(args.chain)) });
                        else {
                            const index = reply.contextList.findIndex((link) => link.set === text);
                            if (index >= 0) reply.contextList.splice(index, 1);
                        }
                    }
                }
                await saveSet(connection, set, previous);
                return '';
            },
        };
    }

    return [
        {
            name: 'qr',
            namedArgumentList: [],
            async callback(_, value) {
                // Unlike /run, index and import use only global and chat sets, including hidden replies.
                const index = Number(value);
                const action = activeSets(connection, chat).flatMap(({ set }) =>
                    set.qrList.map((reply) => ({ set, reply })),
                )[index];
                if (action) return execute(action);
                toast.error(`No Quick Reply at index "${index}".`);
                return '';
            },
        },
        ...[false, true].flatMap((local) => [assign(local, ''), assign(local, '-on'), assign(local, '-off')]),
        {
            name: 'qr-set-list',
            namedArgumentList: [],
            callback(_, source) {
                if (source !== 'global' && source !== 'chat')
                    return JSON.stringify(connection.quickReplies.map((set) => set.name));
                const config = source === 'global' ? quickSettings(host.settings).config : chatConfig(chat);
                return JSON.stringify(
                    config.setList
                        .map(({ set }) => set)
                        .filter((name) => connection.quickReplies.some((set) => set.name === name)),
                );
            },
        },
        {
            name: 'qr-list',
            namedArgumentList: [],
            callback: (_, value) => JSON.stringify(lookup(String(value))?.qrList.map((reply) => reply.label)) ?? '',
        },
        replyCommand('create'),
        replyCommand('get'),
        replyCommand('update'),
        replyCommand('delete'),
        replyCommand('contextadd'),
        replyCommand('contextdel'),
        replyCommand('contextclear'),
        setCommand('create'),
        setCommand('update'),
        setCommand('delete'),
        {
            name: 'qr-arg',
            namedArgumentList: [],
            splitUnnamedArgument: true,
            splitUnnamedArgumentCount: 2,
            callback({ _scope }, values) {
                if (!Array.isArray(values)) return '';
                const [key, value] = values;
                _scope.setMacro('arg::' + key, value, String(key).includes('*'));
                return '';
            },
        },
        {
            name: 'import',
            namedArgumentList: [{ name: 'from' }],
            splitUnnamedArgument: true,
            callback(args, values) {
                if (!args.from) throw new Error('/import requires from= to be set.');
                if (!Array.isArray(values) || !values[0]) throw new Error('Name at least one closure to import.');
                const { reply } = findQuickReply(String(args.from), connection, chat);
                // Only inspect top-level assignments. Importing a library never runs its commands.
                const library = run.parser.parse(reply.message, true, null, run.controller);
                for (let i = 0; i < values.length; i++) {
                    const name = String(values[i]);
                    let dest = name;
                    if (values[i + 1] === 'as' && values[i + 2]) {
                        dest = String(values[i + 2]);
                        i += 2;
                    }
                    const closure = exportedClosure(library, name);
                    if (!closure) throw new Error(`No scoped closure named "${name}" found in "${args.from}"`);
                    if (args._scope.existsVariableInScope(dest)) args._scope.setVariable(dest, closure);
                    else args._scope.letVariable(dest, closure);
                }
                return '';
            },
        },
    ];
}

function exportedClosure(library: SlashCommandClosure, name: string) {
    for (const { command, namedArgumentList, unnamedArgumentList } of library.executorList) {
        if (command?.name !== 'let' && command?.name !== 'var') continue;
        const key = namedArgumentList.find((arg) => arg.name === 'key');
        const value = unnamedArgumentList[key ? 0 : 1]?.value;
        if ((key ?? unnamedArgumentList[0])?.value === name && value instanceof SlashCommandClosure) return value;
    }
}
