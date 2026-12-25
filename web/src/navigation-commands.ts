import { toast } from 'svelte-sonner';
import type { NamedArguments, SlashCommand } from '#shared/slash-commands/SlashCommand.js';
import { isFalseBoolean, isTrueBoolean } from '#shared/strings.js';
import { getCharacter, listCharacters } from './characters.ts';
import { builtIn } from './built-ins.ts';
import { removeChat, renameChat, rememberChat, searchChats } from './chat-files.ts';
import type { ChatSession } from './chat-session.svelte.ts';
import type { CommandHost, CommandShell, CommandView } from './command-host.ts';
import { fields, string } from './fields.ts';
import { getGroup, listGroups } from './groups.ts';
import { missingGroupChat, newGroupChat } from './group-files.ts';
import { names } from './lore-settings.ts';
import { createChat } from './new-chat.ts';
import { libraryTags, tagName } from './tags.ts';
import { tokenCounter } from './token-counter.ts';

export async function characterChat(avatar: string, host: CommandHost) {
    const card = await getCharacter(avatar, host.signal);
    const files = await searchChats(avatar, '', host.signal);
    const current = files.find((item) => item.file === card.chat) ?? files[0];
    return { avatar, file: current?.file ?? (await createChat(avatar, host.settings)) };
}

export function navigationCommands(
    host: CommandHost,
    chat: ChatSession,
    shell: CommandShell,
    view: CommandView,
): SlashCommand[] {
    const { target } = view;
    const { avatar = '', group, file } = target;
    const { messages, solo, signal } = host;
    const stored = !!(avatar || group);

    async function openGroup(id: string) {
        const current = String((await getGroup(id, signal)).chat_id);
        const file = (await missingGroupChat(current)) ? await newGroupChat(id, host.settings) : current;
        await host.switchChat({ group: id, file });
    }

    async function linked(name: string) {
        if (!name || !(await searchChats(avatar, '', signal, group)).some((item) => item.file === name)) return '';
        await host.switchChat({ ...target, file: name });
        if (avatar) await rememberChat(avatar, name);
        return name;
    }

    function parent() {
        const saved = string(solo.metadata.main_chat);
        if (saved || group || !file.includes('Checkpoint #')) return saved;
        return file.slice(0, file.lastIndexOf('Checkpoint #')).trim();
    }

    function checkpoint(index: number) {
        return string(fields(messages[index]?.extra).bookmark_link);
    }

    function id(args: NamedArguments, value: unknown) {
        // The parser passes '' for an omitted argument. The original commands coerce it to row zero.
        return Number(args.mesId ?? value ?? messages.length - 1);
    }

    function reload() {
        host.stop();
        void chat.pending?.then(() => {
            if (!chat.saveError) location.reload();
        });
        return '';
    }

    function extension(action: string): SlashCommand {
        return {
            name: 'extension-' + action,
            aliases: action === 'exists' ? ['extension-installed'] : [],
            namedArgumentList: [{ name: 'state' }, { name: 'reload' }],
            async callback(args, value) {
                const name = builtIn(String(value));
                if (action === 'exists') return String(!!name);
                if (!name) return '';
                const settings = fields(host.settings.extension_settings);
                const disabled = new Set(names(settings.disabledExtensions));
                const enabled = !disabled.has(name);
                if (action === 'state') return String(enabled);
                const state = String(args.state);
                const enable =
                    action === 'toggle'
                        ? isTrueBoolean(state) || (!isFalseBoolean(state) && !enabled)
                        : action === 'enable';
                if (enable === enabled) return name;
                if (enable) disabled.delete(name);
                else disabled.add(name);
                await host.saveSettings({
                    ...host.settings,
                    extension_settings: { ...settings, disabledExtensions: [...disabled] },
                });
                if (!isFalseBoolean(String(args.reload))) reload();
                return name;
            },
        };
    }

    return [
        {
            name: 'panels',
            aliases: ['togglepanels'],
            namedArgumentList: [],
            async callback() {
                await shell.closeDrawer();
                return '';
            },
        },
        ...['exists', 'state', 'toggle', 'enable', 'disable'].map(extension),
        { name: 'reload-page', namedArgumentList: [], callback: reload },
        { name: 'getchatname', namedArgumentList: [], callback: () => (stored ? file : '') },
        {
            name: 'closechat',
            namedArgumentList: [],
            async callback() {
                await host.switchChat();
                return '';
            },
        },
        {
            name: 'tempchat',
            namedArgumentList: [],
            async callback() {
                await host.switchChat({ avatar: '', file: 'Temporary chat' });
                return '';
            },
        },
        {
            name: 'chat-reload',
            namedArgumentList: [],
            async callback() {
                await host.switchChat(target);
                return '';
            },
        },
        {
            name: 'chat-manager',
            aliases: ['chat-history', 'manage-chats'],
            namedArgumentList: [],
            callback() {
                shell.showChats();
                return '';
            },
        },
        {
            name: 'chat-jump',
            aliases: ['chat-scrollto', 'floor-teleport'],
            namedArgumentList: [],
            async callback(_, value) {
                const index = Number(value);
                if (Number.isInteger(index) && messages[index]) await view.reveal(0, false, index);
                else toast.warning('Choose a message in this chat.');
                return '';
            },
        },
        {
            name: 'chat-render',
            namedArgumentList: [{ name: 'scroll' }],
            async callback(args, value) {
                await view.reveal(
                    value && Number.isFinite(Number(value)) ? Math.max(0, Math.floor(Number(value))) : messages.length,
                    isTrueBoolean(String(args.scroll)),
                );
                return '';
            },
        },
        {
            name: 'go',
            aliases: ['char'],
            namedArgumentList: [],
            async callback(_, value) {
                if (!value) return '';
                const name = String(value);
                const card = await host.findCharacter(name);
                if (card?.avatar) {
                    await host.openCharacter(card.avatar);
                    return card.name;
                }
                const match = (await listGroups(signal)).find((item) => tagName(item.name ?? '') === tagName(name));
                if (!match) return '';
                await openGroup(String(match.id));
                return match.name ?? '';
            },
        },
        {
            name: 'random',
            namedArgumentList: [],
            async callback(_, value) {
                const cards = await listCharacters(signal);
                const data = libraryTags(host.settings, cards)?.data;
                const tag = data?.tags.find((item) => tagName(item.name) === tagName(String(value)));
                const pool = value
                    ? cards.filter((card) => tag && data?.tag_map[card.avatar]?.includes(tag.id))
                    : cards;
                const card = pool[Math.floor(Math.random() * pool.length)];
                if (!card) return '';
                await host.openCharacter(card.avatar);
                return card.name;
            },
        },
        {
            name: 'newchat',
            namedArgumentList: [{ name: 'delete' }],
            async callback(args) {
                if (!stored) return '';
                await host.flush();
                const file = group ? await newGroupChat(group, host.settings) : await createChat(avatar, host.settings);
                await host.switchChat({ ...target, file });
                if (isTrueBoolean(String(args.delete))) await removeChat(target, host.settings);
                return '';
            },
        },
        {
            name: 'delchat',
            namedArgumentList: [],
            async callback() {
                if (!stored) return '';
                await host.flush();
                await removeChat(target, host.settings);
                if (group) await openGroup(group);
                else await host.openCharacter(avatar);
                return '';
            },
        },
        {
            name: 'renamechat',
            namedArgumentList: [],
            async callback(_, value) {
                if (!value || !stored) return '';
                await host.flush();
                await host.switchChat(await renameChat(target, String(value).trim()));
                return '';
            },
        },
        {
            name: 'branch-create',
            namedArgumentList: [],
            async callback(args, value) {
                const index = id(args, value);
                if (!stored || !messages[index]) return '';
                const name = await chat.copyChat(avatar, index);
                host.changed();
                await host.switchChat({ ...target, file: name });
                if (avatar) await rememberChat(avatar, name);
                return name;
            },
        },
        {
            name: 'checkpoint-create',
            namedArgumentList: [{ name: 'mesId' }],
            async callback(args, value) {
                const index = Number(args.mesId ?? messages.length - 1);
                if (!stored || !messages[index] || typeof value !== 'string') return '';
                const name = await chat.copyChat(avatar, index, value);
                host.changed();
                await host.saveChat();
                return name;
            },
        },
        { name: 'checkpoint-get', namedArgumentList: [], callback: (args, value) => checkpoint(id(args, value)) },
        {
            name: 'checkpoint-go',
            namedArgumentList: [],
            callback: (args, value) => linked(checkpoint(id(args, value))),
        },
        { name: 'checkpoint-parent', namedArgumentList: [], callback: parent },
        { name: 'checkpoint-exit', namedArgumentList: [], callback: () => linked(parent()) },
        {
            name: 'checkpoint-list',
            namedArgumentList: [{ name: 'links' }],
            callback(args) {
                const links = isTrueBoolean(String(args.links));
                return JSON.stringify(messages.flatMap((_, i) => (checkpoint(i) ? [links ? checkpoint(i) : i] : [])));
            },
        },
        {
            name: 'count',
            namedArgumentList: [],
            callback() {
                const text = messages
                    .filter((item) => item.mes && !item.is_system)
                    .map((item) => item.mes)
                    .join(' ');
                const count = tokenCounter(solo.settings).getTokenCount(text);
                toast.success('Estimated tokens: ' + count);
                return String(count);
            },
        },
    ];
}
