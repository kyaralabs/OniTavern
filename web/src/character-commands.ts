import { toast } from 'svelte-sonner';
import type { NamedArguments, SlashCommand } from '#shared/slash-commands/SlashCommand.ts';
import { returnCommandValue } from '#shared/slash-commands/returns.ts';
import { isFalseBoolean, isTrueBoolean } from '#shared/strings.ts';
import { api, postChat, readChat } from './api.ts';
import { cardNames, editedCards, getCharacter, type Character } from './characters.ts';
import { searchChats } from './chat-files.ts';
import { commandAvatar } from './command-avatar.ts';
import type { CommandHost } from './command-host.ts';
import { fields, string, type Fields } from './fields.ts';
import { listGroups, saveGroup } from './groups.ts';
import { forgetCardScripts } from './regex-script.ts';
import { names } from './lore-settings.ts';

function getCard(host: CommandHost, args: NamedArguments, card: Character) {
    const { data } = card;
    const field = string(args.field);
    const talkativeness = data.extensions?.talkativeness ?? card.talkativeness ?? 0.5;
    const tags = data.tags ?? card.tags ?? [];
    const output = string(args.return ?? 'pipe');
    if (field) {
        const value =
            field === 'tags'
                ? tags.join(', ')
                : field === 'talkativeness'
                  ? talkativeness
                  : (data[field] ?? card[field]);
        return value === undefined ? '' : returnCommandValue(output, value, String(value), host.output);
    }
    const value = {
        avatar: card.avatar,
        name: card.name,
        description: card.description,
        personality: card.personality,
        scenario: card.scenario,
        first_mes: card.first_mes,
        mes_example: card.mes_example,
        creator_notes: data.creator_notes ?? '',
        system_prompt: data.system_prompt ?? '',
        post_history_instructions: data.post_history_instructions ?? '',
        creator: data.creator ?? '',
        character_version: data.character_version ?? '',
        tags,
        talkativeness,
        fav: card.fav ?? data.extensions?.fav ?? false,
        chat: card.chat,
        create_date: card.create_date,
    };
    return returnCommandValue(output, value, JSON.stringify(value, null, 2), host.output);
}

function cardFields(args: NamedArguments) {
    const keys = {
        description: 'description',
        first_mes: 'firstMessage',
        personality: 'personality',
        scenario: 'scenario',
        mes_example: 'messageExamples',
        creator_notes: 'creatorNotes',
        system_prompt: 'systemPrompt',
        post_history_instructions: 'postHistoryInstructions',
        creator: 'creator',
        character_version: 'characterVersion',
    };
    const data: Record<string, string | string[]> = {};
    for (const [field, key] of Object.entries(keys)) {
        if (typeof args[key] === 'string') data[field] = args[key];
    }
    if (typeof args.tags === 'string')
        data.tags = args.tags
            .split(',')
            .map((name) => name.trim())
            .filter(Boolean);
    return data;
}

async function create(host: CommandHost, args: NamedArguments) {
    const name = string(args.name).trim();
    if (!name) return '';
    const image = await commandAvatar(host, args);
    const avatar = await api('POST /api/characters/create', {
        body: {
            ch_name: name,
            ...cardFields(args),
            talkativeness: string(args.talkativeness ?? '0.5'),
            world: string(args.world),
            depth_prompt_prompt: string(args.depthPrompt),
            depth_prompt_depth: string(args.depthPromptDepth ?? '4'),
            depth_prompt_role: string(args.depthPromptRole ?? 'system'),
            fav: String(isTrueBoolean(string(args.favorite))),
            alternate_greetings: [],
            extensions: '{}',
        },
    });
    if (image) await setPortrait(avatar, image);
    host.refresh();
    if (!isFalseBoolean(string(args.select))) await host.openCharacter(avatar);
    return avatar;
}

async function setPortrait(avatar: string, image: Blob) {
    const body = new FormData();
    body.set('avatar_url', avatar);
    body.set('avatar', image, 'avatar.png');
    try {
        await api('POST /api/characters/edit-avatar', { body });
    } catch {
        toast.warning('Card saved, but the portrait could not be uploaded.');
    }
}

async function update(host: CommandHost, args: NamedArguments, card: Character) {
    const { avatar } = card;
    const data = cardFields(args);
    if (typeof args.name === 'string') data.name = args.name;
    const common: Fields = {};
    const talk = parseFloat(string(args.talkativeness));
    if (Number.isFinite(talk)) common.talkativeness = talk;
    if (args.favorite !== undefined) common.fav = isTrueBoolean(string(args.favorite));
    const extensions = { ...common };
    if (args.world !== undefined) extensions.world = args.world;
    const depth: Fields = {};
    if (args.depthPrompt !== undefined) depth.prompt = args.depthPrompt;
    if (args.depthPromptDepth !== undefined) depth.depth = parseInt(string(args.depthPromptDepth));
    if (args.depthPromptRole !== undefined) depth.role = args.depthPromptRole;
    if (Object.keys(depth).length) extensions.depth_prompt = depth;
    const image = await commandAvatar(host, args);
    if (Object.keys(data).length || Object.keys(extensions).length) {
        const details = Object.keys(extensions).length ? { ...data, extensions } : data;
        await api('POST /api/characters/merge-attributes', { body: { avatar, ...data, ...common, data: details } });
    } else if (!image) return avatar;
    if (image) await setPortrait(avatar, image);
    const fresh = await getCharacter(avatar);
    const { solo } = host;
    if (solo.card.avatar === avatar) {
        solo.card = fresh;
        if (solo.hasSpeaker) solo.name2 = fresh.name;
    }
    const group = solo.groupContext;
    if (group) group.members = group.members.map((member) => (member.avatar === avatar ? fresh : member));
    host.settingsChanged();
    editedCards.set(avatar, Date.now());
    host.refresh();
    return avatar;
}

async function duplicate(host: CommandHost, args: NamedArguments, card: Character) {
    const copy = await api('POST /api/characters/duplicate', { body: { avatar_url: card.avatar } });
    if ('error' in copy) return '';
    const tags = fields(host.settings.tag_map);
    const assigned = [...new Set([...names(tags[card.avatar]), ...names(tags[copy.path])])];
    if (assigned.length) await host.saveSettings({ ...host.settings, tag_map: { ...tags, [copy.path]: assigned } });
    host.refresh();
    if (isTrueBoolean(string(args.select))) await host.openCharacter(copy.path);
    return copy.path;
}

// These bindings follow a card file, not its display name. Keep any unrelated settings intact.
async function updateLinks(host: CommandHost, avatar: string, next?: string) {
    const settings = structuredClone(host.settings);
    const extensions = fields(settings.extension_settings);
    const account = fields(settings.accountStorage);
    for (const map of [
        fields(settings.tag_map),
        fields(extensions.character_attachments),
        fields(fields(extensions.gallery).folders),
        fields(fields(extensions.quickReplyV2).characterConfigs),
    ]) {
        if (!Object.hasOwn(map, avatar)) continue;
        if (next) map[next] = map[avatar];
        delete map[avatar];
    }
    if (settings.active_character === avatar) settings.active_character = next ?? null;
    if (next) {
        if (account.assistant === avatar) account.assistant = next;
        const world = fields(fields(settings.world_info_settings ?? settings).world_info);
        for (const entries of [world.charLore, fields(extensions.note).chara]) {
            if (!Array.isArray(entries)) continue;
            const old = entries.find((item) => fields(item).name === avatar.slice(0, -4));
            if (old) fields(old).name = next.slice(0, -4);
        }
    } else {
        for (const prefix of ['AlertWI_', 'mediaWarningShown:']) delete account[prefix + avatar];
    }
    await host.saveSettings(forgetCardScripts(settings, avatar));
}

// Use the revision of each file we read. A concurrent edit must not be overwritten by a batch rename.
async function renameMessages(file: string, group: boolean, old: string, avatar: string, name: string) {
    const target = group ? { id: file } : { avatar_url: avatar, file_name: file };
    const response = await postChat(group ? '/api/chats/group/get' : '/api/chats/get', target, {
        headers: { 'X-Chat-Revision': '1' },
    });
    const chat = await readChat(response);
    if (!Array.isArray(chat)) return;
    let changed = false;
    for (const row of chat) {
        if (row.is_user || row.is_system || Object.hasOwn(row, 'chat_metadata')) continue;
        if (group) {
            const url = string(row.force_avatar);
            if (!url.includes(encodeURIComponent(old))) continue;
            row.force_avatar = url.replace(encodeURIComponent(old), encodeURIComponent(avatar));
            row.original_avatar = avatar;
        } else if (row.name === undefined || fields(row.extra).type === 'narrator') continue;
        row.name = name;
        changed = true;
    }
    if (changed) {
        const base_revision = response.headers.get('X-Chat-Revision');
        if (!base_revision) throw new Error('Chat revision unavailable.');
        if (group) await api('POST /api/chats/group/save', { body: { id: file, chat, base_revision } });
        else await api('POST /api/chats/save', { body: { avatar_url: avatar, file_name: file, chat, base_revision } });
    }
}

async function rename(host: CommandHost, args: NamedArguments, value: string) {
    const { card, groupContext } = host.solo;
    if (groupContext || !card.avatar) return 'false';
    const silent = isTrueBoolean(string(args.silent ?? 'true'));
    const name = value || (!silent && window.prompt('New character name', card.name));
    if (!name || name === card.name) return 'false';
    const old = card.avatar;
    await host.flush();
    const { avatar } = await api('POST /api/characters/rename', { body: { avatar_url: old, new_name: name } });
    cardNames.delete(old);
    host.refresh();
    try {
        await updateLinks(host, old, avatar);
        for (const group of await listGroups()) {
            if (!group.members?.includes(old)) continue;
            const members = group.members.map((id) => (id === old ? avatar : id));
            await saveGroup({ ...group, members }, group);
            for (const file of group.chats ?? []) await renameMessages(String(file), true, old, avatar, name);
        }
        const chats =
            args.chats === undefined
                ? !silent && (await host.confirm('Update the character name in past chats too?'))
                : isTrueBoolean(string(args.chats));
        if (chats) {
            for (const { file } of await searchChats(avatar, '')) await renameMessages(file, false, old, avatar, name);
        }
    } finally {
        await host.switchChat({ avatar, file: host.file });
    }
    return 'true';
}

async function remove(host: CommandHost, args: NamedArguments, card: Character) {
    const chats = isTrueBoolean(string(args.deleteChats));
    if (
        !isTrueBoolean(string(args.silent)) &&
        !(await host.confirm('Delete ' + card.name + (chats ? ' and all associated chats?' : '?')))
    )
        return 'false';
    if (
        !host.solo.card.avatar &&
        !host.solo.groupContext &&
        !(await host.confirm(
            'Deleting this character will close your temporary chat and discard its messages. Continue?',
        ))
    )
        return 'false';
    await host.flush();
    await api('POST /api/characters/delete', {
        body: { avatar_url: card.avatar, if_unchanged: String(card.date_added), delete_chats: chats },
    });
    cardNames.delete(card.avatar);
    host.refresh();
    try {
        await updateLinks(host, card.avatar);
    } finally {
        await host.switchChat();
    }
    return 'true';
}

export function characterCommands(host: CommandHost): SlashCommand[] {
    function edit(name: string, run: typeof getCard, ...aliases: string[]): SlashCommand {
        return {
            name,
            aliases,
            namedArgumentList: [],
            async callback(args) {
                const card = args.char
                    ? await host.findCharacter(string(args.char))
                    : host.solo.groupContext
                      ? undefined
                      : host.solo.card;
                if (!card?.avatar) return name === 'char-delete' ? 'false' : '';
                return run(host, args, card);
            },
        };
    }
    return [
        { name: 'char-create', namedArgumentList: [], callback: (args) => create(host, args) },
        edit('char-get', getCard, 'char-data'),
        edit('char-update', update),
        edit('char-duplicate', duplicate, 'dupe'),
        edit('char-delete', remove),
        {
            name: 'rename-char',
            namedArgumentList: [],
            callback: (args, value) => rename(host, args, String(value ?? '')),
        },
    ];
}
