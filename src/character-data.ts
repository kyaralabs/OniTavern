import fs from 'node:fs';
import path from 'node:path';

import _ from 'lodash';
import type { z } from 'zod';

import { readCharacterData } from './character-storage.ts';
import { readWorldInfoFile } from './endpoints/worldinfo.ts';
import type { characters } from './schemas/characters.ts';
import type { TavernCardV2 } from './types/spec-v2.ts';
import type { UserDirectoryList } from './users.ts';
import { deepMerge, humanizedDateTime, tryParse } from './util.ts';

type CharacterForm = z.input<(typeof characters)['POST /api/characters/create']['body']>;

// Stored cards can mix legacy fields, partial V2 data and fields added by other editors.
export type Character = Pick<
    CharacterForm,
    | 'description'
    | 'personality'
    | 'scenario'
    | 'first_mes'
    | 'mes_example'
    | 'creator'
    | 'tags'
    | 'depth_prompt_prompt'
    | 'depth_prompt_depth'
    | 'depth_prompt_role'
> &
    Record<string, unknown> & {
        // V2 cards can copy arbitrary extension values into these legacy fields.
        fav?: unknown;
        talkativeness?: unknown;
        json_data?: string;
        name?: string;
        spec?: string;
        data?: Partial<TavernCardV2['data']>;
        creatorcomment?: string;
        chat?: string | null;
        create_date?: string | null;
        avatar?: string;
        date_added?: number;
        date_last_chat?: number;
        chat_size?: number;
        data_size?: number;
    };

type LegacyCharacter = Character & Pick<CharacterForm, 'fav' | 'talkativeness'> & { spec?: undefined };
type StoredCharacter = LegacyCharacter | (Character & { spec: string });

function calculateChatSize(charDir: string) {
    let chatSize = 0;
    let dateLastChat = 0;

    if (fs.existsSync(charDir)) {
        for (const chat of fs.readdirSync(charDir)) {
            const chatStat = fs.statSync(path.join(charDir, chat));
            chatSize += chatStat.size;
            dateLastChat = Math.max(dateLastChat, chatStat.mtimeMs);
        }
    }

    return { chatSize, dateLastChat };
}

/** Only get fields that are used to display the character list. */
function toShallow(character: Character) {
    return {
        shallow: true,
        name: character.name,
        avatar: character.avatar,
        chat: character.chat,
        fav: character.fav,
        date_added: character.date_added,
        create_date: character.create_date,
        date_last_chat: character.date_last_chat,
        chat_size: character.chat_size,
        data_size: character.data_size,
        tags: character.tags,
        data: {
            name: _.get(character, 'data.name', ''),
            character_version: _.get(character, 'data.character_version', ''),
            creator: _.get(character, 'data.creator', ''),
            creator_notes: _.get(character, 'data.creator_notes', ''),
            tags: _.get(character, 'data.tags', []),
            extensions: {
                fav: _.get(character, 'data.extensions.fav', false),
                world: _.get(character, 'data.extensions.world', ''),
            },
        },
    };
}

/** Read a card and calculate its statistics for the character list or detail view. */
export async function processCharacter(
    item: string,
    directories: UserDirectoryList,
    mode: 'full' | 'shallow' | 'compact' = 'full',
) {
    try {
        const imgFile = path.join(directories.characters, item);
        const charStat = fs.statSync(imgFile);
        const imgData = await readCharacterData(imgFile, charStat);

        const card = JSON.parse(imgData);
        const character = getCharaCardV2(card, directories, false);
        character.avatar = item;
        character.json_data = imgData;
        character.date_added = charStat.ctimeMs;
        character.create_date = character.create_date || new Date(Math.round(charStat.ctimeMs)).toISOString();
        const chatsDirectory = path.join(directories.chats, item.replace('.png', ''));

        const { chatSize, dateLastChat } = calculateChatSize(chatsDirectory);
        character.chat_size = chatSize;
        character.date_last_chat = dateLastChat;
        character.data_size =
            typeof character.data === 'object'
                ? Object.values(character.data).reduce<number>((acc, val) => acc + String(val).length, 0)
                : 0;
        if (mode === 'shallow') return toShallow(character);

        // A V2 card already has its data in json_data. The browser restores it and its legacy
        // aliases locally. Keep converted V1 cards intact, as their data is generated here.
        if (mode === 'compact' && card.spec !== undefined && character.data) {
            for (const key of ['description', 'personality', 'scenario', 'first_mes', 'mes_example'] as const) {
                if (character.data[key] !== undefined) delete character[key];
            }
            delete character.data;
        }
        return character;
    } catch (err) {
        console.error(`Could not process character: ${item}`);

        if (err instanceof SyntaxError) {
            console.error(`${item} does not contain a valid JSON object.`);
        } else {
            console.error('An unexpected error occurred: ', err);
        }

        return {
            date_added: 0,
            date_last_chat: 0,
            chat_size: 0,
        };
    }
}

/** For legacy cards, fill in a missing creation date unless the caller will supply the file date. */
export function getCharaCardV2(card: StoredCharacter, directories: UserDirectoryList, hoistDate = true) {
    if (card.spec !== undefined) return readFromV2(card);

    const converted = convertToV2(card, directories);
    if (hoistDate && !converted.create_date) converted.create_date = new Date().toISOString();
    return converted;
}

export function convertToV2(char: LegacyCharacter, directories: UserDirectoryList) {
    // Simulate incoming data from frontend form
    const result = charaFormatData(
        {
            json_data: JSON.stringify(char),
            ch_name: char.name,
            description: char.description,
            personality: char.personality,
            scenario: char.scenario,
            first_mes: char.first_mes,
            mes_example: char.mes_example,
            creator_notes: char.creatorcomment,
            talkativeness: char.talkativeness,
            fav: char.fav,
            creator: char.creator,
            tags: char.tags,
            depth_prompt_prompt: char.depth_prompt_prompt,
            depth_prompt_depth: char.depth_prompt_depth,
            depth_prompt_role: char.depth_prompt_role,
        },
        directories,
    );

    result.chat = char.chat ?? `${char.name} - ${humanizedDateTime()}`;
    result.create_date = char.create_date;

    return result;
}

/**
 * Removes fields that are not meant to be shared.
 */
export function unsetPrivateFields(char: Record<string, unknown>) {
    _.set(char, 'fav', false);
    _.set(char, 'data.extensions.fav', false);
    _.unset(char, 'chat');
}

// CharX and BYAF supply the name either at the top level or inside V2 data.
export function readFromV2(
    char: Character & ({ name: string } | { data: { name: string } }),
): Character & { name: string };
export function readFromV2(char: Character): Character;
export function readFromV2(char: Character) {
    if (char.data === undefined) {
        console.warn(`Char ${char.name} has Spec v2 data missing`);
        return char;
    }

    // If 'json_data' was already saved, don't let it propagate
    _.unset(char, 'json_data');

    const fieldMappings = {
        name: 'name',
        description: 'description',
        personality: 'personality',
        scenario: 'scenario',
        first_mes: 'first_mes',
        mes_example: 'mes_example',
        talkativeness: 'extensions.talkativeness',
        fav: 'extensions.fav',
        tags: 'tags',
    };

    for (const [charField, v2Path] of Object.entries(fieldMappings)) {
        const v2Value: unknown = _.get(char.data, v2Path);
        // Missing optional extensions clear the corresponding legacy values.
        if (v2Value === undefined && !v2Path.startsWith('extensions.')) {
            console.warn(`Char ${char.name} has Spec v2 data missing for unknown field: ${charField}`);
            continue;
        }
        if (char[charField] !== undefined && v2Value !== undefined && String(char[charField]) !== String(v2Value)) {
            console.warn(
                `Char ${char.name} has Spec v2 data mismatch with Spec v1 for field: ${charField}`,
                char[charField],
                v2Value,
            );
        }
        char[charField] = v2Value;
    }

    char.chat = char.chat ?? `${char.name} - ${humanizedDateTime()}`;

    return char;
}

/** Full forms supply the defaults. An edit of a stored card supplies only the fields to change. */
export function charaFormatData(
    data: Partial<CharacterForm>,
    directories: UserDirectoryList,
    stored?: StoredCharacter,
): Character {
    // Preserve foreign keys from other editors, but never nest a copy of the original JSON.
    const char = stored
        ? stored.spec === undefined
            ? convertToV2(stored, directories)
            : stored
        : tryParse<Character>(data.json_data) || {};
    _.unset(char, 'json_data');

    function set(field: keyof CharacterForm, target: string, value: unknown = data[field] || '') {
        if (!stored || data[field] !== undefined) _.set(char, target, value);
    }

    // Multipart fields are strings. JSON can also send booleans and numbers.
    const fav = data.fav === true || data.fav == 'true';
    const talkativeness = data.talkativeness === 0 ? 0 : data.talkativeness || 0.5;
    const greetings = data.alternate_greetings;
    // Multipart has no empty array. A single empty field clears the list on partial edits.
    const alternateGreetings =
        typeof greetings === 'string' ? (stored && !greetings ? [] : [greetings]) : (greetings ?? []);
    const tags =
        typeof data.tags === 'string'
            ? data.tags
                  .split(',')
                  .map((x) => x.trim())
                  .filter(Boolean)
            : data.tags || [];

    // Keep legacy aliases in sync with the V2 data. A display name edit keeps the filename and chat pointer.
    const definitions = ['description', 'personality', 'scenario', 'first_mes', 'mes_example'] as const;
    const rename = !stored || data.ch_name !== (char.data?.name ?? char.name);
    if (rename) _.set(char, 'name', data.ch_name);
    for (const key of definitions) set(key, key);
    set('creator_notes', 'creatorcomment');
    if (!stored) {
        _.set(char, 'avatar', 'none');
        _.set(char, 'chat', data.ch_name + ' - ' + humanizedDateTime());
    }
    set('talkativeness', 'talkativeness', talkativeness);
    set('fav', 'fav', fav);
    set('tags', 'tags', tags);

    _.set(char, 'spec', 'chara_card_v2');
    _.set(char, 'spec_version', '2.0');
    if (rename) _.set(char, 'data.name', data.ch_name);
    for (const key of [...definitions, 'creator_notes', 'system_prompt', 'post_history_instructions'] as const) {
        set(key, 'data.' + key);
    }
    set('tags', 'data.tags', tags);
    set('creator', 'data.creator');
    set('character_version', 'data.character_version');
    set('alternate_greetings', 'data.alternate_greetings', alternateGreetings);

    // ST extension fields to V2 object
    set('talkativeness', 'data.extensions.talkativeness', talkativeness);
    set('fav', 'data.extensions.fav', fav);
    const previousWorld = stored?.data?.extensions?.world;
    set('world', 'data.extensions.world');

    // Spec extension: depth prompt
    const depth_default = 4;
    const role_default = 'system';
    const depth_value = !isNaN(Number(data.depth_prompt_depth)) ? Number(data.depth_prompt_depth) : depth_default;
    const role_value = data.depth_prompt_role ?? role_default;
    set('depth_prompt_prompt', 'data.extensions.depth_prompt.prompt', data.depth_prompt_prompt ?? '');
    set('depth_prompt_depth', 'data.extensions.depth_prompt.depth', depth_value);
    set('depth_prompt_role', 'data.extensions.depth_prompt.role', role_value);

    // Unlinking removes the embedded copy. Leave it alone on unrelated edits, even if the linked file changed.
    if (previousWorld && data.world === '') {
        _.unset(char, 'data.character_book');
    } else if (data.world && data.world !== previousWorld) {
        try {
            const file = readWorldInfoFile(directories, data.world, false);
            if (stored && (!file || typeof file !== 'object')) throw new Error('Could not load the new lorebook.');

            if (file && typeof file === 'object') {
                // Keep the imported book unless the file has World Info entries to convert.
                if ('originalData' in file && file.originalData) {
                    _.set(char, 'data.character_book', file.originalData);
                }
                if ('entries' in file && file.entries) {
                    _.set(char, 'data.character_book', {
                        entries: Object.values(file.entries as WorldEntry[] | Record<string, WorldEntry>).map(
                            convertWorldInfoEntry,
                        ),
                        name: data.world,
                    });
                }
            }
        } catch (error) {
            if (stored) throw error;
            console.warn(`Failed to read world info file: ${data.world}. Character book will not be available.`);
        }
    }

    if (data.extensions) {
        try {
            const extensions: unknown = JSON.parse(data.extensions);
            // Deep merge the extensions object
            _.set(char, 'data.extensions', deepMerge(char.data?.extensions, extensions));
        } catch {
            console.warn(`Failed to parse extensions JSON: ${data.extensions}`);
        }
    }

    return char;
}

// World Info accepts both arrays and keyed objects with editor-specific fields.
type WorldEntry = Record<string, unknown> & { extensions?: Record<string, unknown> };
function convertWorldInfoEntry(entry: WorldEntry) {
    return {
        id: entry.uid,
        keys: entry.key,
        secondary_keys: entry.keysecondary,
        character_filter: entry.characterFilter,
        comment: entry.comment,
        content: entry.content,
        constant: entry.constant,
        selective: entry.selective,
        insertion_order: entry.order,
        enabled: !entry.disable,
        position: entry.position == 0 ? 'before_char' : 'after_char',
        use_regex: true, // ST keys are always regex
        extensions: {
            ...entry.extensions,
            position: entry.position,
            exclude_recursion: entry.excludeRecursion,
            display_index: entry.displayIndex,
            probability: entry.probability ?? null,
            useProbability: entry.useProbability ?? false,
            depth: entry.depth ?? 4,
            selectiveLogic: entry.selectiveLogic ?? 0,
            outlet_name: entry.outletName ?? '',
            group: entry.group ?? '',
            group_override: entry.groupOverride ?? false,
            group_weight: entry.groupWeight ?? null,
            prevent_recursion: entry.preventRecursion ?? false,
            delay_until_recursion: entry.delayUntilRecursion ?? false,
            scan_depth: entry.scanDepth ?? null,
            match_whole_words: entry.matchWholeWords ?? null,
            use_group_scoring: entry.useGroupScoring ?? false,
            case_sensitive: entry.caseSensitive ?? null,
            automation_id: entry.automationId ?? '',
            role: entry.role ?? 0,
            vectorized: entry.vectorized ?? false,
            sticky: entry.sticky ?? null,
            cooldown: entry.cooldown ?? null,
            delay: entry.delay ?? null,
            match_persona_description: entry.matchPersonaDescription ?? false,
            match_character_description: entry.matchCharacterDescription ?? false,
            match_character_personality: entry.matchCharacterPersonality ?? false,
            match_character_depth_prompt: entry.matchCharacterDepthPrompt ?? false,
            match_scenario: entry.matchScenario ?? false,
            match_creator_notes: entry.matchCreatorNotes ?? false,
            triggers: entry.triggers ?? [],
            ignore_budget: entry.ignoreBudget ?? false,
        },
    };
}
