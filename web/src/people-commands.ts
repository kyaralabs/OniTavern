import Fuse from 'fuse.js';
import { toast } from 'svelte-sonner';
import type { NamedArguments, NamedArgumentsCapture, SlashCommand } from '#shared/slash-commands/SlashCommand.js';
import { isFalseBoolean, isTrueBoolean, parseStringArray } from '#shared/strings.js';
import { getCharacter, listCharacters } from './characters.ts';
import { editedGroups } from './chat.ts';
import { ask } from './command-dialogs.ts';
import type { CommandHost } from './command-host.ts';
import { characterCommands } from './character-commands.ts';
import { personaCommands } from './persona-commands.ts';
import { string } from './fields.ts';
import { groupFields, listGroups, writeGroup } from './groups.ts';
import { importTags } from './import-tags.ts';
import { createTag, libraryTags, ordered, tagName } from './tags.ts';

export async function findCommandCharacter(host: CommandHost, name: string, args?: NamedArgumentsCapture) {
    const tags = args?.tag ?? [];
    if (!Array.isArray(tags) || !tags.every((tag) => typeof tag === 'string'))
        throw new Error('Tag filters must be names.');
    const data = tags.length ? libraryTags(host.settings, [])?.data : undefined;
    const matches = (avatar: string) =>
        tags.every((name) => data?.tags.some((tag) => tag.name === name && data.tag_map[avatar]?.includes(tag.id)));
    const byName = (card: { name: string; avatar: string }) =>
        !name ||
        card.avatar === name ||
        (!args && card.avatar === name + '.png') ||
        card.name.localeCompare(name, undefined, { sensitivity: 'base' }) === 0;
    function first<T>(cards: T[]) {
        if (args && cards.length > 1 && !isTrueBoolean(string(args.quiet)))
            toast.warning('Multiple characters matched.');
        return cards[0];
    }
    const { solo } = host;
    if (!isFalseBoolean(string(args?.preferCurrent))) {
        const current = solo.groupContext?.members ?? [solo.card];
        const preferred = first(current.filter((card) => matches(card.avatar) && byName(card)));
        if (preferred) return preferred;
    }
    const cards = (await listCharacters(host.signal)).filter((card) => matches(card.avatar));
    const match =
        cards.find((card) => card.avatar === name || card.avatar === name + '.png') ?? first(cards.filter(byName));
    return match && getCharacter(match.avatar, host.signal);
}

async function memberCommand(host: CommandHost, action: string, args: NamedArguments, value: string) {
    const context = host.solo.groupContext;
    if (!context) {
        toast.warning('Open a group chat to use /member-' + action + '.');
        return '';
    }
    const fields = groupFields(context.group);
    const { members, disabled_members } = fields;
    if (action === 'count') return String(members.length);
    if (!value) return '';

    let added = '';
    if (action === 'add') {
        const card = await findCommandCharacter(host, value, { preferCurrent: 'false' });
        if (!card || members.includes(card.avatar)) return '';
        members.push(card.avatar);
        added = card.name;
        context.group = await writeGroup(context.group, fields);
        context.members.push(card);
    } else {
        const index = parseInt(value);
        const cards = context.members;
        const byName = Number.isNaN(index);
        const card = byName
            ? new Fuse(cards, { keys: ['avatar', 'name'] }).search(value)[0]?.item
            : cards.find((card) => card.avatar === members[index]);
        if (!card) return '';
        const { avatar } = card;
        if (action === 'get') {
            const field = args.field ?? 'name';
            if (field === 'name' || field === 'avatar') return card[field];
            if (field === 'index' && !byName) return String(index);
            // A name search returns the character's library index for both fields.
            if (field === 'id' || field === 'index')
                return String((await listCharacters(host.signal)).findIndex((item) => item.avatar === avatar));
            return '';
        }
        if (action === 'peek') {
            host.editCharacter(card);
            return '';
        }
        const at = members.indexOf(avatar);
        if (action === 'disable') {
            if (!disabled_members.includes(avatar)) disabled_members.push(avatar);
        } else if (action === 'enable') {
            fields.disabled_members = disabled_members.filter((item) => item !== avatar);
        } else if (action === 'remove') {
            members.splice(at, 1);
        } else {
            const to = at + (action === 'up' ? -1 : 1);
            if (!members[to]) return '';
            [members[at], members[to]] = [members[to], members[at]];
        }
        context.group = await writeGroup(context.group, fields);
        context.members = members.flatMap((id) => cards.find((item) => item.avatar === id) ?? []);
    }
    editedGroups.set(String(context.group.id), Date.now());
    host.settingsChanged();
    host.refresh();
    return added;
}

async function tagCommand(host: CommandHost, action: string, args: NamedArguments, name: string) {
    const group = host.solo.groupContext?.group;
    if (action === 'import' && group) return 'false';
    const target = string(args.name);
    const card = target ? await host.findCharacter(target) : group ? undefined : host.solo.card;
    const id = card
        ? undefined
        : target
          ? (await listGroups(host.signal)).find((item) => item.name && tagName(item.name) === tagName(target))?.id
          : group?.id;
    const key = card?.avatar ?? id?.toString();
    const settings = host.settings;
    const source = libraryTags(settings, []);
    if (!key || !source) return action === 'list' ? '' : 'false';
    if (action === 'import') {
        const modes: Record<string, number> = { ask: 1, none: 2, all: 3, existing: 4 };
        const mode = string(args.mode);
        if (!card || (mode && !Object.hasOwn(modes, mode))) return 'false';
        const power = { ...settings.power_user, import_card_tags: undefined, tag_import_setting: modes[mode] };
        const batch = importTags(mode ? { ...settings, power_user: power } : settings, [card]);
        if (!batch) return 'false';
        let chosen = batch.choices;
        if (batch.ask) {
            const answer = await ask(host.signal, {
                kind: 'buttons',
                multiple: true,
                text: 'Which tags should be added to this character?',
                buttons: chosen.map((text) => ({ text, icon: '', tooltip: '' })),
                args: {},
            });
            chosen = parseStringArray(answer ?? '');
        }
        if (!chosen.length) return 'false';
        await host.saveSettings({ ...settings, ...batch.apply(chosen) });
        return 'true';
    }

    const { tags, tag_map } = source.data;
    const ids = tag_map[key] ?? [];
    if (action === 'list') {
        const assigned = tags.filter((tag) => ids.includes(tag.id));
        return ordered(assigned, source.sort, new Map())
            .map((tag) => tag.name)
            .join(', ');
    }
    if (!name) return 'false';
    let tag = tags.find((item) => tagName(item.name) === tagName(name));
    if (!tag && action === 'add') {
        tag = createTag(name, tags.reduce((n, item) => Math.max(n, item.sort_order ?? 0), 0) + 1);
        tags.push(tag);
    }
    if (!tag) return 'false';
    const index = ids.indexOf(tag.id);
    if (action === 'exists') return String(index !== -1);
    if (action === 'add' ? index !== -1 : index === -1) return 'false';
    if (action === 'add') ids.push(tag.id);
    else ids.splice(index, 1);
    tag_map[key] = ids;
    await host.saveSettings({ ...settings, ...source.data });
    return 'true';
}

export function peopleCommands(host: CommandHost): SlashCommand[] {
    const member = (action: string, ...aliases: string[]): SlashCommand => ({
        name: 'member-' + action,
        aliases,
        namedArgumentList: [],
        callback: (args, value) => memberCommand(host, action, args, String(value ?? '').trim()),
    });
    const tag = (action: string): SlashCommand => ({
        name: 'tag-' + action,
        namedArgumentList: [],
        callback: (args, value) => tagCommand(host, action, args, String(value ?? '')),
    });
    return [
        ...characterCommands(host),
        ...personaCommands(host),
        {
            name: 'char-find',
            aliases: ['findchar'],
            namedArgumentList: [{ name: 'tag', acceptsMultiple: true }],
            callback: async (args, name) => (await findCommandCharacter(host, String(name ?? ''), args))?.avatar ?? '',
        },
        member('get', 'getmember', 'memberget'),
        member('count', 'countmember', 'membercount'),
        member('add', 'addmember', 'memberadd'),
        member('remove', 'removemember', 'memberremove'),
        member('enable', 'enable', 'enablemember', 'memberenable'),
        member('disable', 'disable', 'disablemember', 'memberdisable'),
        member('up', 'upmember', 'memberup'),
        member('down', 'downmember', 'memberdown'),
        member('peek', 'peek', 'memberpeek', 'peekmember'),
        tag('add'),
        tag('remove'),
        tag('exists'),
        tag('list'),
        tag('import'),
    ];
}
