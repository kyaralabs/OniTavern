import { DEFAULT_WEIGHT, world_info_logic } from './world-info-activation.ts';
import { DEFAULT_DEPTH } from './world-info-prompt.ts';
import { GENERATION_TYPE_TRIGGERS } from './prompt-constants.ts';
import { isTrueBoolean, parseStringArray } from './strings.ts';
import { type CharacterFilter, filterItems, isFilterItem, updateLegacyFilter } from './world-info-character-filter.ts';

export type WIEntryFieldDefinition = {
    /** Default value for the field */
    default: unknown;
    /** Type of the field, can be 'string', 'number', 'boolean', 'array', 'enum' */
    type: string;
    /** Read and write the old character filter fields for existing scripts */
    legacyFilter?: boolean;
    /** Whether to exclude this field from the template */
    excludeFromTemplate?: boolean;
    /** Optional filter function for array fields to filter out unwanted values */
    arrayFilter?: (value: unknown) => boolean;
};

/**
 * Definitions of types for new WI entries
 *
 * Use `newEntryTemplate` if you just need the template that contains default values
 */
export const newWorldInfoEntryDefinition: { [key: string]: WIEntryFieldDefinition } = {
    key: { default: [], type: 'array' },
    keysecondary: { default: [], type: 'array' },
    comment: { default: '', type: 'string' },
    content: { default: '', type: 'string' },
    constant: { default: false, type: 'boolean' },
    vectorized: { default: false, type: 'boolean' },
    selective: { default: true, type: 'boolean' },
    selectiveLogic: { default: world_info_logic.AND_ANY, type: 'enum' },
    addMemo: { default: false, type: 'boolean' },
    order: { default: 100, type: 'number' },
    position: { default: 0, type: 'number' },
    disable: { default: false, type: 'boolean' },
    ignoreBudget: { default: false, type: 'boolean' },
    excludeRecursion: { default: false, type: 'boolean' },
    preventRecursion: { default: false, type: 'boolean' },
    matchPersonaDescription: { default: false, type: 'boolean' },
    matchCharacterDescription: { default: false, type: 'boolean' },
    matchCharacterPersonality: { default: false, type: 'boolean' },
    matchCharacterDepthPrompt: { default: false, type: 'boolean' },
    matchScenario: { default: false, type: 'boolean' },
    matchCreatorNotes: { default: false, type: 'boolean' },
    delayUntilRecursion: { default: 0, type: 'number' },
    probability: { default: 100, type: 'number' },
    useProbability: { default: true, type: 'boolean' },
    depth: { default: DEFAULT_DEPTH, type: 'number' },
    outletName: { default: '', type: 'string' },
    group: { default: '', type: 'string' },
    groupOverride: { default: false, type: 'boolean' },
    groupWeight: { default: DEFAULT_WEIGHT, type: 'number' },
    scanDepth: { default: null, type: 'number?' },
    caseSensitive: { default: null, type: 'boolean?' },
    matchWholeWords: { default: null, type: 'boolean?' },
    useGroupScoring: { default: null, type: 'boolean?' },
    automationId: { default: '', type: 'string' },
    role: { default: 0, type: 'enum' },
    sticky: { default: null, type: 'number?' },
    cooldown: { default: null, type: 'number?' },
    delay: { default: null, type: 'number?' },
    characterFilter: { default: [], type: 'array', excludeFromTemplate: true },
    characterFilterNames: { default: [], type: 'array', legacyFilter: true },
    characterFilterTags: { default: [], type: 'array', legacyFilter: true },
    characterFilterExclude: { default: false, type: 'boolean', legacyFilter: true },
    triggers: {
        default: [],
        type: 'array',
        arrayFilter: (value) => (GENERATION_TYPE_TRIGGERS as readonly unknown[]).includes(value),
    },
};

export const newWorldInfoEntryTemplate = Object.fromEntries(
    Object.entries(newWorldInfoEntryDefinition)
        .filter(([_, value]) => !value.excludeFromTemplate && !value.legacyFilter)
        .map(([key, value]) => [key, value.default]),
);

export function readEntryField(
    entry: Record<string, unknown> & { characterFilter?: CharacterFilter },
    field: string,
    tags: { name: string; id: string }[],
    substituteParams: (text: string) => string,
) {
    const filter = entry.characterFilter;
    let fieldValue;
    switch (field) {
        case 'characterFilter':
            return JSON.stringify(filterItems(filter));
        case 'characterFilterNames':
            fieldValue = filterItems(filter)
                .filter((item) => item.type === 'character')
                .map((item) => item.name);
            break;
        case 'characterFilterTags': {
            const items = filterItems(filter);
            fieldValue = tags
                .filter((tag) => items.some((item) => item.type === 'tag' && item.name === tag.id))
                .map((tag) => tag.name);
            break;
        }
        case 'characterFilterExclude':
            fieldValue = Array.isArray(filter)
                ? filter.length > 0 && filterItems(filter).every((item) => item.state === 'excluded')
                : (filter?.isExclude ?? false);
            break;
        default:
            fieldValue = entry[field] ?? newWorldInfoEntryDefinition[field]?.default;
    }

    if (fieldValue === undefined) {
        return '';
    }

    if (Array.isArray(fieldValue)) {
        return JSON.stringify(fieldValue.map((x) => substituteParams(x)));
    }

    return substituteParams(String(fieldValue));
}

/** Write the old filter aliases through the same conversion as the entry editor. */
export function writeEntryField(
    entry: Record<string, unknown> & { characterFilter?: CharacterFilter },
    field: string,
    value: string,
    tags: { name: string; id: string }[],
    characterName: (name: string) => string,
    warnImpossibleFilter: (items: import('./world-info-character-filter.ts').FilterItem[]) => void,
    warn: (message: string) => void,
) {
    const filter = entry.characterFilter;
    switch (field) {
        case 'characterFilter': {
            let items;
            try {
                items = JSON.parse(value);
            } catch {
                warn('characterFilter must be a JSON array');
                return false;
            }
            if (!Array.isArray(items) || !items.every(isFilterItem)) {
                warn('Each filter item needs a type, name and state.');
                return false;
            }
            warnImpossibleFilter(items);
            entry.characterFilter = items;
            break;
        }
        case 'characterFilterNames': {
            const names = parseStringArray(value)
                .map(characterName)
                .filter(Boolean)
                .filter((name, i, all) => all.indexOf(name) === i);
            entry.characterFilter = updateLegacyFilter(filter, 'names', names);
            break;
        }
        case 'characterFilterTags': {
            const names = parseStringArray(value);
            const ids = tags.filter((tag) => names.includes(tag.name)).map((tag) => tag.id);
            entry.characterFilter = updateLegacyFilter(filter, 'tags', ids);
            break;
        }
        case 'characterFilterExclude':
            entry.characterFilter = updateLegacyFilter(filter, 'isExclude', isTrueBoolean(value));
            break;
        default: {
            const { default: initial, arrayFilter = () => true } = newWorldInfoEntryDefinition[field];
            if (!Object.hasOwn(entry, field)) entry[field] = initial;
            if (Array.isArray(entry[field])) {
                entry[field] = parseStringArray(value).filter(arrayFilter);
            } else if (typeof entry[field] === 'boolean') {
                entry[field] = isTrueBoolean(value);
            } else if (typeof entry[field] === 'number') {
                entry[field] = Number(value);
            } else {
                entry[field] = value;
            }
        }
    }

    return true;
}
