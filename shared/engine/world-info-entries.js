import { getStringHash } from './strings.js';
import { byWorldInfoOrder } from './world-info-prompt.js';

export const world_info_insertion_strategy = {
    evenly: 0,
    character_first: 1,
    global_first: 2,
};

const KNOWN_DECORATORS = ['@@activate', '@@dont_activate'];

/**
 * @typedef {import('./world-info-timed-effects.js').WIScanEntry & import('./world-info-prompt.js').ActivatedEntry & {
 *   uid: number, constant?: boolean, disable?: boolean, vectorized?: boolean, selective?: boolean,
 *   characterFilter?: import('./world-info-character-filter.js').CharacterFilter, triggers?: string[],
 *   delayUntilRecursion?: boolean | number | string, excludeRecursion?: boolean, preventRecursion?: boolean,
 *   group?: string, groupWeight?: number, groupOverride?: boolean, ignoreBudget?: boolean,
 *   useProbability?: boolean, probability?: number,
 * }} WorldInfoEntry
 * @typedef {{entries: Record<string, WorldInfoEntry>}} WorldInfoBook
 * @typedef {WorldInfoEntry & {world: string}} BookEntry
 * @typedef {BookEntry & {decorators: string[], hash: number}} ScanEntry
 *
 * @typedef {object} BookLinks
 * @property {string[]} global
 * @property {{name?: string, data?: {extensions?: {world?: string}}}} [character]
 * @property {{name: string, extraBooks: string[]}[]} [charLore]
 * @property {string} [chat]
 * @property {string} [persona]
 * @property {number} strategy
 * @property {() => string | null | undefined} getCharaFilename
 * @property {(name: string) => Promise<WorldInfoBook | null | undefined>} load
 * @property {(lists: {globalLore: BookEntry[], characterLore: BookEntry[], chatLore: BookEntry[], personaLore: BookEntry[]}) => unknown} onLoaded
 */

/**
 * @param {WorldInfoBook | null | undefined} data
 * @param {string} world
 */
function bookEntries(data, world) {
    return !data ? [] : Object.values(data.entries).map(({ uid, ...rest }) => ({ uid, world, ...rest }));
}

/** @param {BookLinks} books */
async function getCharacterLore(books) {
    const character = books.character;
    const name = character?.name;
    /** @type {Set<string>} */
    let worldsToSearch = new Set();

    const baseWorldName = character?.data?.extensions?.world;
    if (baseWorldName) {
        worldsToSearch.add(baseWorldName);
    }

    const fileName = books.getCharaFilename();
    const extraCharLore = books.charLore?.find((e) => e.name === fileName);
    if (extraCharLore) {
        worldsToSearch = new Set([...worldsToSearch, ...extraCharLore.extraBooks]);
    }

    if (!worldsToSearch.size) {
        return [];
    }

    /** @type {BookEntry[]} */
    let entries = [];
    for (const worldName of worldsToSearch) {
        if (books.global.includes(worldName)) {
            console.debug(
                `[WI] Character ${name}'s world ${worldName} is already activated in global world info! Skipping...`,
            );
            continue;
        }

        if (books.chat === worldName) {
            console.debug(`[WI] Character ${name}'s world ${worldName} is already activated in chat lore! Skipping...`);
            continue;
        }

        if (books.persona === worldName) {
            console.debug(
                `[WI] Character ${name}'s world ${worldName} is already activated in persona lore! Skipping...`,
            );
            continue;
        }

        const data = await books.load(worldName);
        const newEntries = bookEntries(data, worldName);
        entries = entries.concat(newEntries);

        if (!newEntries.length) {
            console.debug(`[WI] Character ${name}'s world ${worldName} could not be found or is empty`);
        }
    }

    console.debug(`[WI] Character ${name}'s lore has ${entries.length} world info entries`, [...worldsToSearch]);
    return entries;
}

/** @param {BookLinks} books */
async function getGlobalLore(books) {
    if (!books.global?.length) {
        return [];
    }

    /** @type {BookEntry[]} */
    let entries = [];
    for (const worldName of books.global) {
        const data = await books.load(worldName);
        const newEntries = bookEntries(data, worldName);
        entries = entries.concat(newEntries);
    }

    console.debug(`[WI] Global world info has ${entries.length} entries`, books.global);

    return entries;
}

/** @param {BookLinks} books */
async function getChatLore(books) {
    const chatWorld = books.chat;

    if (!chatWorld) {
        return [];
    }

    if (books.global.includes(chatWorld)) {
        console.debug(`[WI] Chat world ${chatWorld} is already activated in global world info! Skipping...`);
        return [];
    }

    const data = await books.load(chatWorld);
    const entries = bookEntries(data, chatWorld);

    console.debug(`[WI] Chat lore has ${entries.length} entries`, [chatWorld]);

    return entries;
}

/** @param {BookLinks} books */
async function getPersonaLore(books) {
    const chatWorld = books.chat;
    const personaWorld = books.persona;

    if (!personaWorld) {
        return [];
    }

    if (chatWorld === personaWorld) {
        console.debug(`[WI] Persona world ${personaWorld} is already activated in chat world! Skipping...`);
        return [];
    }

    if (books.global.includes(personaWorld)) {
        console.debug(`[WI] Persona world ${personaWorld} is already activated in global world info! Skipping...`);
        return [];
    }

    const data = await books.load(personaWorld);
    const entries = bookEntries(data, personaWorld);

    console.debug(`[WI] Persona lore has ${entries.length} entries`, [personaWorld]);

    return entries;
}

/**
 * Load linked books concurrently. Listeners can edit the four lists before sorting.
 * Book links and the strategy may be getters so changes during a load remain visible.
 * @param {BookLinks} books
 * @returns {Promise<ScanEntry[]>}
 */
export async function loadWorldInfoEntries(books) {
    try {
        const [globalLore, characterLore, chatLore, personaLore] = await Promise.all([
            getGlobalLore(books),
            getCharacterLore(books),
            getChatLore(books),
            getPersonaLore(books),
        ]);

        await books.onLoaded({
            globalLore,
            characterLore,
            chatLore,
            personaLore,
        });

        let entries;

        switch (Number(books.strategy)) {
            case world_info_insertion_strategy.evenly:
                entries = [...globalLore, ...characterLore].sort(byWorldInfoOrder);
                break;
            case world_info_insertion_strategy.character_first:
                entries = [...characterLore.sort(byWorldInfoOrder), ...globalLore.sort(byWorldInfoOrder)];
                break;
            case world_info_insertion_strategy.global_first:
                entries = [...globalLore.sort(byWorldInfoOrder), ...characterLore.sort(byWorldInfoOrder)];
                break;
            default:
                console.error('[WI] Unknown WI insertion strategy:', books.strategy, 'defaulting to evenly');
                entries = [...globalLore, ...characterLore].sort(byWorldInfoOrder);
                break;
        }

        // Chat lore always goes first, then persona lore, then the rest
        const ordered = [...chatLore.sort(byWorldInfoOrder), ...personaLore.sort(byWorldInfoOrder), ...entries];

        // Calculate hash and parse decorators. Split maps to preserve old hashes.
        const scanned = ordered
            .map((entry) => {
                const [decorators, content] = parseDecorators(entry.content || '');
                return { ...entry, decorators, content };
            })
            .map((entry) => {
                const hash = getStringHash(JSON.stringify(entry));
                return { ...entry, hash };
            });

        console.debug(
            `[WI] Found ${scanned.length} world lore entries. Sorted by strategy`,
            Object.entries(world_info_insertion_strategy).find((x) => x[1] === books.strategy),
        );

        // Need to deep clone the entries to avoid modifying the cached data
        return structuredClone(scanned);
    } catch (e) {
        console.error(e);
        return [];
    }
}

/**
 * Parse decorators from worldinfo content
 * @param {string} content The content to parse
 * @returns {[string[],string]} The decorators found in the content and the content without decorators
 */
function parseDecorators(content) {
    /**
     * Check if the decorator is known
     * @param {string} data string to check
     * @returns {boolean} true if the decorator is known
     */
    const isKnownDecorator = (data) => {
        if (data.startsWith('@@@')) {
            data = data.substring(1);
        }

        for (let i = 0; i < KNOWN_DECORATORS.length; i++) {
            if (data.startsWith(KNOWN_DECORATORS[i])) {
                return true;
            }
        }
        return false;
    };

    if (content.startsWith('@@')) {
        let newContent = content;
        const splited = content.split('\n');
        let decorators = [];
        let fallbacked = false;

        for (let i = 0; i < splited.length; i++) {
            if (splited[i].startsWith('@@')) {
                if (splited[i].startsWith('@@@') && !fallbacked) {
                    continue;
                }

                if (isKnownDecorator(splited[i])) {
                    decorators.push(splited[i].startsWith('@@@') ? splited[i].substring(1) : splited[i]);
                    fallbacked = false;
                } else {
                    fallbacked = true;
                }
            } else {
                newContent = splited.slice(i).join('\n');
                break;
            }
        }
        return [decorators, newContent];
    }

    return [[], content];
}
