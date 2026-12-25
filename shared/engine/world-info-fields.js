import { DEFAULT_WEIGHT, world_info_logic } from './world-info-activation.js';
import { DEFAULT_DEPTH } from './world-info-prompt.js';
import { GENERATION_TYPE_TRIGGERS } from './prompt-constants.js';
import { isTrueBoolean, parseStringArray } from './strings.js';
import { filterItems, isFilterItem, updateLegacyFilter } from './world-info-character-filter.js';

/**
 * @typedef {object} WIEntryFieldDefinition
 * @property {any} default - Default value for the field
 * @property {string} type - Type of the field, can be 'string', 'number', 'boolean', 'array', 'enum'
 * @property {boolean} [legacyFilter=false] - Read and write the old character filter fields for existing scripts
 * @property {boolean} [excludeFromTemplate=false] - Whether to exclude this field from the template
 * @property {(value: any) => boolean} [arrayFilter] - Optional filter function for array fields to filter out unwanted values
 */

/**
 * Definitions of types for new WI entries
 *
 * Use `newEntryTemplate` if you just need the template that contains default values
 *
 * @type {{[key: string]: WIEntryFieldDefinition}}
 */
export const newWorldInfoEntryDefinition = {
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
    triggers: { default: [], type: 'array', arrayFilter: (value) => GENERATION_TYPE_TRIGGERS.includes(value) },
};

export const newWorldInfoEntryTemplate = Object.fromEntries(
    Object.entries(newWorldInfoEntryDefinition)
        .filter(([_, value]) => !value.excludeFromTemplate && !value.legacyFilter)
        .map(([key, value]) => [key, value.default]),
);

/**
 * @param {Record<string, any>} entry
 * @param {string} field
 * @param {{name:string, id:string}[]} tags
 * @param {(text:string)=>string} substituteParams
 */
export function readEntryField(entry, field, tags, substituteParams) {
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

/**
 * Write the old filter aliases through the same conversion as the entry editor.
 * @param {Record<string, any>} entry
 * @param {string} field
 * @param {string} value
 * @param {{name:string, id:string}[]} tags
 * @param {(name:string)=>string} characterName
 * @param {(items:import('./world-info-character-filter.js').FilterItem[])=>void} warnImpossibleFilter
 * @param {(message:string)=>void} warn
 */
export function writeEntryField(entry, field, value, tags, characterName, warnImpossibleFilter, warn) {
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
