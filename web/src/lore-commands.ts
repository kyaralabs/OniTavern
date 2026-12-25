import Fuse from 'fuse.js';
import { toast } from 'svelte-sonner';
import { substituteParams } from '#shared/macros/macro-system.js';
import type { NamedArguments, SlashCommand } from '#shared/slash-commands/SlashCommand.js';
import { isFalseBoolean, isTrueBoolean } from '#shared/strings.js';
import { newWorldInfoEntryDefinition, readEntryField, writeEntryField } from '#shared/world-info-fields.js';
import { WorldInfoTimedEffects } from '#shared/world-info-timed-effects.js';
import { editedCards, listCharacters, updateCharacter } from './characters.ts';
import type { CommandHost } from './command-host.ts';
import type { Connection } from './connection.svelte.ts';
import { string } from './fields.ts';
import { editEntry, entryById, entryDefaults, freeId } from './lore-entries.ts';
import { checkName, loadBook, saveBook, updateBooks, type OpenBook } from './lore-files.ts';
import { extraBooks, globalBooks, withExtraBooks, withGlobalBooks } from './lore-settings.ts';
import { savedPersonas } from './personas.ts';
import { libraryTags, tagName } from './tags.ts';

export function loreCommands(host: CommandHost, connection: Connection): SlashCommand[] {
    const { solo, signal } = host;
    const { metadata } = solo;

    async function create(name: unknown, fallback: string) {
        const base = fallback
            .replace(/[^a-z0-9 -]/gi, '_')
            .replace(/_{2,}/g, '_')
            .slice(0, 64);
        let selected = string(name) || base;
        await updateBooks(undefined, async (names) => {
            if (!name) for (let i = 1; names.includes(selected); i++) selected = base + ' (' + i + ')';
            checkName(names, selected);
            signal.throwIfAborted();
            await saveBook(selected, { entries: {} });
            connection.worldNames = [...names, selected].sort((a, b) => a.localeCompare(b));
        });
        return selected;
    }

    async function book(args: NamedArguments) {
        const name = string(args.file);
        if (connection.worldNames.includes(name)) return loadBook(name);
        toast.warning('Choose an existing lorebook.');
    }

    async function save(source: OpenBook, entry: Record<string, unknown>) {
        const data = structuredClone(source.data);
        editEntry(data, entry);
        await updateBooks(source, async () => {
            signal.throwIfAborted();
            await saveBook(source.name, data);
        });
    }

    function tags() {
        return libraryTags(host.settings, [])?.data.tags ?? [];
    }

    function timed(set: boolean): SlashCommand {
        return {
            name: set ? 'wi-set-timed-effect' : 'wi-get-timed-effect',
            namedArgumentList: [{ name: 'file' }, { name: 'effect' }, { name: set ? 'uid' : 'format' }],
            async callback(args, value) {
                const source = await book(args);
                const effect = args.effect;
                if (!source || (effect !== 'sticky' && effect !== 'cooldown' && effect !== 'delay')) return '';
                const row = entryById(source.data, Number(set ? args.uid : value));
                if (!row) return '';
                const entry = { ...row, world: source.name };
                const chat = host.messages.filter((row) => !row.is_system).map((row) => string(row.mes));
                const effects = new WorldInfoTimedEffects(chat, [entry], () => metadata);
                const current = effects.getEffectMetadata(effect, entry);
                if (!set)
                    return string(args.format).trim().toLowerCase() === 'number'
                        ? String(current ? current.end - chat.length : 0)
                        : String(!!current);
                if (!row[effect]) {
                    toast.warning('Set the duration of this effect in the entry first.');
                    return '';
                }
                const state = String(value).trim().toLowerCase();
                const toggle = ['toggle', 't', ''].includes(state);
                const enabled = toggle ? !current : isTrueBoolean(state) || (!isFalseBoolean(state) && !!current);
                effects.setTimedEffect(effect, entry, enabled);
                host.changed();
                return '';
            },
        };
    }

    return [
        timed(false),
        timed(true),
        {
            name: 'world',
            namedArgumentList: [{ name: 'state' }, { name: 'silent' }],
            async callback(args, value) {
                const selected = new Set(globalBooks(host.settings));
                const silent = isTrueBoolean(string(args.silent));
                const text = String(value).trim().toLowerCase();
                if (!text) selected.clear();
                else
                    for (const id of text.split(',')) {
                        const name = connection.worldNames.find((name) => name.toLowerCase() === id);
                        if (!name) {
                            if (!silent) toast.warning('No lorebook named ' + id);
                            continue;
                        }
                        if (args.state === 'off' || (args.state === 'toggle' && selected.has(name)))
                            selected.delete(name);
                        else selected.add(name);
                        if (!silent) toast.success((selected.has(name) ? 'Activated ' : 'Deactivated ') + name);
                    }
                // The original multiselect returns selected options in list order.
                await host.saveSettings(
                    withGlobalBooks(
                        host.settings,
                        connection.worldNames.filter((name) => selected.has(name)),
                    ),
                );
                return '';
            },
        },
        {
            name: 'getglobalbooks',
            aliases: ['getgloballore', 'getglobalwi'],
            namedArgumentList: [],
            callback: () => JSON.stringify(globalBooks(host.settings)),
        },
        {
            name: 'getchatbook',
            aliases: ['getchatlore', 'getchatwi'],
            namedArgumentList: [{ name: 'create' }, { name: 'name' }],
            async callback(args) {
                const current = string(metadata.world_info);
                if (connection.worldNames.includes(current)) return current;
                if (isFalseBoolean(string(args.create)) || (!solo.card.avatar && !solo.groupContext)) return '';
                const name = await create(args.name, 'Chat Book ' + host.file);
                metadata.world_info = name;
                host.changed();
                await host.saveChat();
                return name;
            },
        },
        {
            name: 'getpersonabook',
            aliases: ['getpersonalore', 'getpersonawi'],
            namedArgumentList: [{ name: 'create' }, { name: 'name' }],
            async callback(args) {
                const current = string(solo.power.persona_description_lorebook);
                if (current || !isTrueBoolean(string(args.create))) return current;
                const name = await create(args.name, 'Persona Book ' + solo.name1);
                const data = savedPersonas(host.settings);
                const profile = data.persona_descriptions[solo.userAvatar];
                if (profile) profile.lorebook = name;
                await host.saveSettings({
                    ...host.settings,
                    power_user: { ...solo.power, ...(profile && data), persona_description_lorebook: name },
                });
                return name;
            },
        },
        {
            name: 'getcharbook',
            aliases: ['getcharlore', 'getcharwi'],
            namedArgumentList: [{ name: 'type' }, { name: 'create' }, { name: 'name' }],
            async callback(args, value) {
                if (solo.groupContext && !value) throw new Error('Choose a character in this group.');
                const card = await host.findCharacter(String(value));
                if (!card?.avatar) return '';
                const type = string(args.type).trim().toLowerCase() || 'primary';
                const books = [];
                const main = string(card.data.extensions?.world);
                if (type === 'all' || (type === 'primary' && main)) books.push(main);
                if (type === 'all' || type === 'additional') books.push(...extraBooks(host.settings, card.avatar));
                if (isTrueBoolean(string(args.create)) && !books.length) {
                    const name = await create(args.name, 'Character Book ' + card.name);
                    if (type === 'additional')
                        await host.saveSettings(withExtraBooks(host.settings, card.avatar, [name]));
                    else {
                        await updateCharacter(card, { world: name });
                        card.data.extensions = { ...card.data.extensions, world: name };
                        editedCards.set(card.avatar, Date.now());
                    }
                    books.push(name);
                }
                return type === 'primary' ? (books[0] ?? '') : JSON.stringify([...new Set(books.filter(Boolean))]);
            },
        },
        {
            name: 'findentry',
            aliases: ['findlore', 'findwi'],
            namedArgumentList: [{ name: 'field' }, { name: 'file' }],
            async callback(args, value) {
                const source = await book(args);
                if (!source) return '';
                const field = string(args.field) || 'key';
                let text = String(value);
                if (typeof newWorldInfoEntryDefinition[field]?.default === 'boolean') {
                    if (isTrueBoolean(text)) text = 'true';
                    else if (isFalseBoolean(text)) text = 'false';
                }
                const rows = Object.values(source.data.entries);
                const found = new Fuse(rows, { keys: [field], threshold: 0.3 }).search(text)[0];
                return String(found?.item.uid ?? '');
            },
        },
        {
            name: 'getentryfield',
            aliases: ['getlorefield', 'getwifield'],
            namedArgumentList: [{ name: 'field' }, { name: 'file' }],
            async callback(args, value) {
                const source = await book(args);
                const field = string(args.field) || 'content';
                const entry =
                    source && Object.values(source.data.entries).find((row) => String(row.uid) === String(value));
                if (!entry || !Object.hasOwn(newWorldInfoEntryDefinition, field)) return '';
                return readEntryField(entry, field, tags(), substituteParams);
            },
        },
        {
            name: 'createentry',
            aliases: ['createlore', 'createwi'],
            namedArgumentList: [{ name: 'file' }, { name: 'key' }],
            async callback(args, value) {
                const source = await book(args);
                if (!source) return '';
                const uid = freeId(source.data);
                const entry = { uid, ...entryDefaults(), content: String(value) };
                if (args.key) Object.assign(entry, { key: [args.key], comment: args.key, addMemo: true });
                await save(source, entry);
                return String(uid);
            },
        },
        {
            name: 'setentryfield',
            aliases: ['setlorefield', 'setwifield'],
            namedArgumentList: [{ name: 'field' }, { name: 'file' }, { name: 'uid' }],
            async callback(args, value) {
                const source = await book(args);
                const field = string(args.field) || 'content';
                if (!source || !Object.hasOwn(newWorldInfoEntryDefinition, field)) return '';
                const row = entryById(source.data, Number(args.uid));
                if (!row) return '';
                const entry = structuredClone(row);
                const cards = field === 'characterFilterNames' ? await listCharacters(signal) : [];
                const character = (name: string) =>
                    cards
                        .find((card) => card.avatar === name || tagName(card.name) === tagName(name))
                        ?.avatar.replace(/\.png$/, '') ?? '';
                const text = String(value).replace(/\\([{}|])/g, '$1');
                if (
                    writeEntryField(
                        entry,
                        field,
                        text,
                        tags(),
                        character,
                        (items) => {
                            for (const type of ['character', 'persona']) {
                                if (items.filter((item) => item.type === type && item.state === 'required').length > 1)
                                    toast.warning(
                                        'Only one ' + type + ' can be active at a time. This entry will never match.',
                                    );
                            }
                        },
                        (message) => toast.warning(message),
                    )
                )
                    await save(source, entry);
                return '';
            },
        },
    ];
}
