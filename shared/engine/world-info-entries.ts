import { getStringHash } from './strings.ts';
import { byWorldInfoOrder } from './world-info-prompt.ts';

export const world_info_insertion_strategy = {
    evenly: 0,
    character_first: 1,
    global_first: 2,
};

const KNOWN_DECORATORS = ['@@activate', '@@dont_activate'];

export type WorldInfoEntry = import('./world-info-timed-effects.ts').WIScanEntry &
    Partial<import('./world-info-prompt.ts').ActivatedEntry> & {
        uid: number;
        constant?: boolean;
        disable?: boolean;
        vectorized?: boolean;
        selective?: boolean;
        characterFilter?: import('./world-info-character-filter.ts').CharacterFilter;
        triggers?: string[];
        delayUntilRecursion?: boolean | number | string;
        excludeRecursion?: boolean;
        preventRecursion?: boolean;
        group?: string;
        groupWeight?: number;
        groupOverride?: boolean;
        ignoreBudget?: boolean;
        useProbability?: boolean;
        probability?: number;
    };
export type WorldInfoBook = { entries: Record<string, WorldInfoEntry> | WorldInfoEntry[] };
export type BookEntry = WorldInfoEntry & { world: string };
export type ScanEntry = BookEntry & { content: string; decorators: string[]; hash: number };
export type BookLinks = {
    global: string[];
    character?: { name?: string; data?: { extensions?: { world?: string } } };
    charLore?: { name: string; extraBooks: string[] }[];
    chat?: string;
    persona?: string;
    strategy: number;
    getCharaFilename: () => string | null | undefined;
    load: (name: string) => Promise<WorldInfoBook | null | undefined>;
    onLoaded: (lists: {
        globalLore: BookEntry[];
        characterLore: BookEntry[];
        chatLore: BookEntry[];
        personaLore: BookEntry[];
    }) => unknown;
};

function bookEntries(data: WorldInfoBook | null | undefined, world: string) {
    return !data ? [] : Object.values(data.entries).map(({ uid, ...rest }) => ({ uid, world, ...rest }));
}

async function getCharacterLore(books: BookLinks) {
    const character = books.character;
    const name = character?.name;

    let worldsToSearch: Set<string> = new Set();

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

    let entries: BookEntry[] = [];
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

async function getGlobalLore(books: BookLinks) {
    if (!books.global?.length) {
        return [];
    }

    let entries: BookEntry[] = [];
    for (const worldName of books.global) {
        const data = await books.load(worldName);
        const newEntries = bookEntries(data, worldName);
        entries = entries.concat(newEntries);
    }

    console.debug(`[WI] Global world info has ${entries.length} entries`, books.global);

    return entries;
}

async function getChatLore(books: BookLinks) {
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

async function getPersonaLore(books: BookLinks) {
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
 */
export async function loadWorldInfoEntries(books: BookLinks): Promise<ScanEntry[]> {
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
}

/**
 * Parse decorators from worldinfo content
 * @param content The content to parse
 * @returns The decorators found in the content and the content without decorators
 */
function parseDecorators(content: string): [string[], string] {
    /**
     * Check if the decorator is known
     * @param data string to check
     * @returns true if the decorator is known
     */
    const isKnownDecorator = (data: string): boolean => {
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
        const decorators = [];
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
