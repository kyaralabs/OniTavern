import type { NamedArguments, SlashCommand } from '#shared/slash-commands/SlashCommand.js';
import { stringToRange } from '#shared/slash-commands/messages.js';
import { returnCommandValue } from '#shared/slash-commands/returns.js';
import { isFalseBoolean, isTrueBoolean } from '#shared/strings.js';
import type { PersonaData } from '../../shared/contracts/settings.ts';
import { editedAvatars } from './chat.ts';
import { commandAvatar } from './command-avatar.ts';
import type { CommandHost } from './command-host.ts';
import { string } from './fields.ts';
import { findPersona } from './message-commands.ts';
import { avatarImage, deleteAvatar, listAvatars, uploadAvatar } from './persona-images.ts';
import { bindPersona, connected, library, personaSettings, type Descriptor } from './personas.ts';

const positions = { inprompt: 0, topan: 2, bottoman: 3, atdepth: 4, none: 9 };
const roles = { system: 0, user: 1, assistant: 2 };
const defaults = { description: '', title: '', position: 0, depth: 2, role: 0, lorebook: '' };

function choice(value: unknown, names: Record<string, number>) {
    const key = string(value).toLowerCase();
    if (Object.hasOwn(names, key)) return names[key];
    const id = Number(value);
    if (Object.values(names).includes(id) || (names === positions && id === 1)) return id;
}

function changes(args: NamedArguments) {
    const edits: Descriptor = {};
    for (const key of ['description', 'title', 'lorebook'] as const) {
        if (typeof args[key] === 'string') edits[key] = args[key];
    }
    const position = choice(args.descriptionPosition, positions);
    const role = choice(args.descriptionRole, roles);
    const depth = Number(args.descriptionDepth);
    if (position !== undefined) edits.position = position;
    if (role !== undefined) edits.role = role;
    if (Number.isFinite(depth)) edits.depth = depth;
    return edits;
}

function target(host: CommandHost, data: PersonaData, name: string) {
    const avatar = findPersona(host, name)?.avatar;
    if (avatar) return avatar;
    const active = host.solo.userAvatar || 'user-default.png';
    if (data.personas[active] && (!name || name === active || name === data.personas[active])) return active;
}

async function commit(host: CommandHost, data: PersonaData, active?: string) {
    const { solo } = host;
    const previous = solo.name1;
    const switched = active && active !== solo.userAvatar;
    await host.saveSettings(personaSettings(host.settings, data, active));
    if (switched && solo.power.persona_auto_lock && active !== solo.metadata.persona) {
        solo.metadata.persona = active;
        host.changed();
    }
    if (switched) await host.refreshGreeting(previous);
}

async function setPersona(host: CommandHost, mode: string, name: string) {
    if (!name || !['all', 'lookup', 'temp'].includes(mode)) return '';
    const data = library(host.settings);
    const id = mode !== 'temp' && target(host, data, name);
    if (id) {
        if (id !== host.solo.userAvatar) await commit(host, data, id);
    } else if (mode !== 'lookup') await host.saveSettings({ ...host.settings, username: name });
    return '';
}

function profile(data: PersonaData, avatar: string) {
    const descriptor = data.persona_descriptions[avatar];
    return {
        avatar,
        name: data.personas[avatar],
        description: descriptor?.description ?? '',
        title: descriptor?.title ?? '',
        position: descriptor?.position ?? 0,
        depth: descriptor?.depth ?? 2,
        role: descriptor?.role ?? 0,
        lorebook: descriptor?.lorebook ?? '',
        default: data.default_persona === avatar,
        connections: descriptor?.connections ?? [],
    };
}

async function newPersona(host: CommandHost, data: PersonaData, args: NamedArguments, copy?: string) {
    const name = copy ? data.personas[copy] : string(args.name).trim();
    if (!name) return '';
    const id = Date.now() + '-' + name.replace(/[^a-zA-Z0-9]/g, '') + '.png';
    const portrait = copy ? await avatarImage(copy) : ((await commandAvatar(host, args)) ?? (await avatarImage()));
    host.signal.throwIfAborted();
    if ((await uploadAvatar(portrait, id)) !== id) return '';
    data.personas[id] = name;
    if (copy) {
        const { description, title, position, depth, role, lorebook } = profile(data, copy);
        data.persona_descriptions[id] = { description, title, position, depth, role, lorebook };
    } else data.persona_descriptions[id] = { ...defaults, ...changes(args) };
    const activate = copy ? isTrueBoolean(string(args.select)) : !isFalseBoolean(string(args.select));
    await commit(host, data, activate ? id : undefined);
    return id;
}

async function updatePersona(host: CommandHost, data: PersonaData, args: NamedArguments, id: string) {
    const descriptor = data.persona_descriptions[id];
    if (!descriptor) return '';
    const edits = changes(args);
    const name = string(args.name).trim();
    const image = await commandAvatar(host, args);
    if (image) {
        if ((await uploadAvatar(image, id)) !== id) return '';
        editedAvatars.set(id, Date.now());
    }
    if (name) data.personas[id] = name;
    Object.assign(descriptor, edits);
    const updated = personaSettings(host.settings, data);
    // Keep a temporary name or a per-chat description unless this command edits it.
    if (id === host.solo.userAvatar && updated.power_user) {
        if (name) updated.username = name;
        for (const [key, value] of Object.entries(edits)) {
            if (key !== 'title')
                updated.power_user[key === 'description' ? 'persona_description' : 'persona_description_' + key] =
                    value;
        }
    }
    await host.saveSettings(updated);
    return id;
}

async function removePersona(host: CommandHost, data: PersonaData, args: NamedArguments, id: string) {
    if (
        !isTrueBoolean(string(args.silent)) &&
        !(await host.confirm('Delete the persona and portrait for ' + data.personas[id] + '?'))
    )
        return 'false';
    delete data.personas[id];
    delete data.persona_descriptions[id];
    if (data.default_persona === id) data.default_persona = null;
    const { solo } = host;
    // As on chat open, prefer the chat lock, then a linked persona, then the default.
    const avatars = (await listAvatars(host.signal)).filter((item) => item !== id);
    const valid = (item: string) => avatars.includes(item) && !!data.personas[item];
    const locked = string(solo.metadata.persona);
    let fallback = valid(locked) ? locked : '';
    if (!fallback) {
        const link = currentLink(host);
        const linked = Object.keys(data.persona_descriptions).filter(
            (item) => valid(item) && connected(data.persona_descriptions[item], link),
        );
        fallback =
            linked.length > 1 && solo.power.persona_allow_multi_connections
                ? await host.choosePersona(linked, data, host.signal)
                : linked[0];
    }
    if (!fallback && data.default_persona && valid(data.default_persona)) fallback = data.default_persona;
    if (!fallback && id === solo.userAvatar) fallback = avatars[0];
    host.signal.throwIfAborted();
    await commit(host, data, fallback && fallback !== solo.userAvatar ? fallback : undefined);
    if (solo.metadata.persona === id) {
        delete solo.metadata.persona;
        host.changed();
    }
    await deleteAvatar(id);
    return 'true';
}

function currentLink({ solo }: CommandHost) {
    return solo.groupContext
        ? { type: 'group', id: solo.groupContext.group.id }
        : { type: 'character', id: solo.card.avatar };
}

async function lock(host: CommandHost, type: string, value: string) {
    if (!['chat', 'character', 'default'].includes(type)) return '';
    const { solo } = host;
    const id = solo.userAvatar || 'user-default.png';
    const data = library(host.settings);
    const link = currentLink(host);
    const active =
        type === 'chat'
            ? solo.metadata.persona === id
            : type === 'default'
              ? data.default_persona === id
              : connected(data.persona_descriptions[id] ?? {}, link);
    if (!value) return String(active);
    const toggle = ['toggle', 't'].includes(value.trim().toLowerCase());
    if (!toggle && !isTrueBoolean(value) && !isFalseBoolean(value)) return '';
    const enabled = toggle ? !active : isTrueBoolean(value);
    if (enabled) {
        data.personas[id] ??= solo.name1;
        data.persona_descriptions[id] ??= { ...defaults, connections: [] };
    }
    if (type === 'chat') {
        if (enabled) solo.metadata.persona = id;
        else delete solo.metadata.persona;
        host.changed();
    } else if (type === 'character') {
        if (data.persona_descriptions[id])
            bindPersona(data, id, link, enabled, !!solo.power.persona_allow_multi_connections);
    } else {
        // Both explicit default-lock branches toggle the default on the original page.
        data.default_persona = active ? null : id;
    }
    if (type !== 'chat' || (enabled && !findPersona(host, id))) await commit(host, data);
    return String(enabled);
}

async function sync(host: CommandHost, args: NamedArguments, value: string) {
    const range = value
        ? stringToRange(value, 0, host.messages.length - 1)
        : { start: 0, end: host.messages.length - 1 };
    if (!range) return '';
    const from = string(args.from).trim();
    const { name1, userAvatar } = host.solo;
    if (
        isFalseBoolean(string(args.quiet)) &&
        !(await host.confirm('Attribute the selected user messages to ' + name1 + '?'))
    )
        return '';
    for (const row of host.messages.slice(range.start, range.end + 1)) {
        if (!row.is_user || (from && string(row.name).localeCompare(from, undefined, { sensitivity: 'base' }) !== 0))
            continue;
        row.name = name1;
        row.force_avatar = '/thumbnail?type=persona&file=' + encodeURIComponent(userAvatar);
    }
    host.changed();
    return '';
}

export function personaCommands(host: CommandHost): SlashCommand[] {
    function command(action: string, callback: SlashCommand['callback'], ...aliases: string[]): SlashCommand {
        return { name: 'persona-' + action, aliases, namedArgumentList: [], callback };
    }
    function edit(action: 'get' | 'duplicate' | 'delete' | 'update', ...aliases: string[]) {
        return command(
            action,
            (args) => {
                const data = library(host.settings);
                const id = target(host, data, string(args.persona));
                if (!id) return action === 'delete' ? 'false' : '';
                if (action === 'duplicate') return newPersona(host, data, args, id);
                if (action === 'delete') return removePersona(host, data, args, id);
                if (action === 'update') return updatePersona(host, data, args, id);
                const person = profile(data, id);
                const field = string(args.field);
                if (field && !Object.hasOwn(person, field)) return '';
                const value = field ? person[field as keyof typeof person] : person;
                const text = typeof value === 'object' ? JSON.stringify(value, null, field ? 0 : 2) : String(value);
                return returnCommandValue(string(args.return ?? 'pipe'), value, text, host.output);
            },
            ...aliases,
        );
    }
    return [
        command('create', (args) => newPersona(host, library(host.settings), args)),
        edit('get', 'persona-data'),
        edit('update'),
        edit('duplicate'),
        edit('delete'),
        command(
            'set',
            (args, value) => setPersona(host, string(args.mode ?? 'all'), String(value ?? '').trim()),
            'persona',
            'name',
        ),
        command('lock', (args, value) => lock(host, string(args.type ?? 'chat'), String(value ?? '')), 'lock', 'bind'),
        command('sync', (args, value) => sync(host, args, String(value ?? '')), 'sync'),
    ];
}
