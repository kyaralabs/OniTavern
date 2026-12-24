import { DEFAULT_WEIGHT, parseRegexFromString, world_info_logic } from '#shared/world-info-activation.js';
import { DEFAULT_DEPTH } from '#shared/world-info-prompt.js';
import { worldBook } from '../../shared/contracts/responses.ts';
import { fields, string, type Fields } from './fields.ts';

export type LoreBook = Fields & { entries: Record<string, Fields> | Fields[] };

// Field order is significant for the prompt engine's timed effect hashes. Use
// the original template only on creation, never to rewrite older books.
const template = {
    key: [],
    keysecondary: [],
    comment: '',
    content: '',
    constant: false,
    vectorized: false,
    selective: true,
    selectiveLogic: world_info_logic.AND_ANY,
    addMemo: false,
    order: 100,
    position: 0,
    disable: false,
    ignoreBudget: false,
    excludeRecursion: false,
    preventRecursion: false,
    matchPersonaDescription: false,
    matchCharacterDescription: false,
    matchCharacterPersonality: false,
    matchCharacterDepthPrompt: false,
    matchScenario: false,
    matchCreatorNotes: false,
    delayUntilRecursion: 0,
    probability: 100,
    useProbability: true,
    depth: DEFAULT_DEPTH,
    outletName: '',
    group: '',
    groupOverride: false,
    groupWeight: DEFAULT_WEIGHT,
    scanDepth: null,
    caseSensitive: null,
    matchWholeWords: null,
    useGroupScoring: null,
    automationId: '',
    role: 0,
    sticky: null,
    cooldown: null,
    delay: null,
    triggers: [],
};

export function entryDefaults(): Fields {
    return structuredClone(template);
}

export function splitKeywords(text: string) {
    const keys: string[] = [];
    let start = 0;
    let inRegex = false;
    for (let i = 0; i <= text.length; i++) {
        if (i === start && /\s/.test(text[i])) start++;
        if (text[i] === '/' && text[i - 1] !== '\\') inRegex = i === start;
        if (i < text.length && (text[i] !== ',' || inRegex)) continue;
        const key = text.slice(start, i).trim();
        if (key.startsWith('/') && !parseRegexFromString(key)) {
            keys.push(
                ...key
                    .split(',')
                    .map((part) => part.trim())
                    .filter(Boolean),
            );
        } else if (key) keys.push(key);
        start = i + 1;
    }
    return keys;
}

export function asBook(raw: unknown): LoreBook {
    const result = worldBook.safeParse(raw);
    if (!result.success) throw new Error('This file does not contain a readable lorebook.');
    const { entries } = result.data;
    const ids = new Set<number>();
    for (const [key, { uid }] of Object.entries(entries)) {
        if (ids.has(uid) || (!Array.isArray(entries) && key !== String(uid))) {
            throw new Error('Lorebook entry IDs are duplicated or do not match their keys.');
        }
        ids.add(uid);
    }
    return result.data;
}

export function entryById({ entries }: LoreBook, uid: unknown): Fields | undefined {
    return Array.isArray(entries) ? entries.find((entry) => entry.uid === uid) : entries[String(uid)];
}

function freeId({ entries }: LoreBook) {
    const ids = new Set(Object.values(entries).map((entry) => entry.uid));
    let uid = 0;
    while (ids.has(uid)) uid++;
    return uid;
}

export function newEntry(book: LoreBook): Fields {
    const uid = freeId(book);
    // The old editor sets these values when the new entry is first opened.
    return {
        uid,
        ...entryDefaults(),
        addMemo: true,
        role: null,
        sticky: 0,
        cooldown: 0,
        delay: 0,
        delayUntilRecursion: false,
        displayIndex: uid,
    };
}

export function duplicateEntry(book: LoreBook, entry: Fields): Fields {
    const uid = freeId(book);
    return Object.assign({ uid, ...entryDefaults() }, structuredClone(entry), {
        uid,
        displayIndex: entry.displayIndex ?? entry.uid,
    });
}

export function moveEntry(book: LoreBook, entry: Fields): Fields {
    const last = Object.values(book.entries).reduce(
        (max, item) => Math.max(max, Number(item.displayIndex ?? item.uid)),
        -1,
    );
    return { ...structuredClone(entry), uid: freeId(book), displayIndex: last + 1 };
}

// An imported character book can retain the original card entries alongside
// the World Info entries. Mirror only changed fields, keeping custom metadata.
function originals(book: LoreBook): Fields[] {
    const entries = fields(book.originalData).entries;
    return Array.isArray(entries) ? entries : [];
}

function originalId(entry: Fields) {
    return String(entry?.uid ?? entry?.id);
}

const cardKeys: Record<string, string> = {
    key: 'keys',
    keysecondary: 'secondary_keys',
    characterFilter: 'character_filter',
    order: 'insertion_order',
    comment: 'comment',
    content: 'content',
    constant: 'constant',
    selective: 'selective',
    selectiveLogic: 'selectiveLogic',
};

function setExtension(original: Fields, key: string, value: unknown) {
    const extensions = fields(original.extensions);
    extensions[key] = value;
    original.extensions = extensions;
}

export function editEntry(book: LoreBook, entry: Fields) {
    const { entries } = book;
    const before = entryById(book, entry.uid);
    if (Array.isArray(entries)) {
        if (before) entries[entries.indexOf(before)] = entry;
        else entries.push(entry);
    } else entries[String(entry.uid)] = entry;

    const original = before && originals(book).find((item) => originalId(item) === String(entry.uid));
    if (!original) return;
    for (const [key, value] of Object.entries(entry)) {
        if (JSON.stringify(value) === JSON.stringify(before[key])) continue;
        if (key === 'disable') original.enabled = !value;
        else if (Object.hasOwn(cardKeys, key)) original[cardKeys[key]] = value;
        else if (Object.hasOwn(template, key) && key !== 'addMemo') {
            if (key === 'position') original.position = value === 0 ? 'before_char' : 'after_char';
            const name = key === 'useProbability' ? key : key.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase());
            setExtension(original, name, value);
        }
    }
}

export function deleteEntry(book: LoreBook, entry: Fields) {
    const { entries } = book;
    if (Array.isArray(entries)) book.entries = entries.filter((item) => item.uid !== entry.uid);
    else delete entries[String(entry.uid)];
    const source = originals(book);
    const index = source.findIndex((item) => originalId(item) === String(entry.uid));
    if (index >= 0) source.splice(index, 1);
}

export function reorderEntries(book: LoreBook, ordered: Fields[]) {
    const indices = new Map(ordered.map((entry, index) => [String(entry.uid), index]));
    for (const entry of Object.values(book.entries)) {
        const index = indices.get(String(entry.uid));
        if (index !== undefined) entry.displayIndex = index;
    }
    for (const entry of originals(book)) {
        const index = indices.get(originalId(entry));
        if (index !== undefined) setExtension(entry, 'display_index', index);
    }
}

function risuKeys(value: unknown) {
    return string(value)
        .split(',')
        .map((part) => part.trim());
}

export function importBook(raw: unknown): LoreBook {
    const data = fields(raw);
    const risu = data.type === 'risu';
    const novel = data.lorebookVersion !== undefined;
    if (!risu && !novel && data.kind !== 'memory') return asBook(raw);
    const rows = risu ? data.data : data.entries;
    if (!Array.isArray(rows)) throw new Error('The imported book is missing its entries.');
    const entries: Record<string, Fields> = {};
    for (const [uid, row] of rows.entries()) {
        const item = fields(row);
        const base = { ...entryDefaults(), uid, displayIndex: uid, delayUntilRecursion: false };
        if (risu) {
            entries[uid] = {
                ...base,
                key: risuKeys(item.key),
                keysecondary: item.secondkey ? risuKeys(item.secondkey) : [],
                comment: item.comment,
                content: item.content,
                constant: item.alwaysActive,
                selective: item.selective,
                order: item.insertorder,
                addMemo: true,
                probability: item.activationPercent ?? 100,
                useProbability: item.activationPercent ?? true,
            };
        } else {
            const comment = novel ? string(item.displayName) : item.name;
            entries[uid] = {
                ...base,
                key: novel ? item.keys : item.keywords,
                comment,
                content: novel ? item.text : item.entry,
                selective: false,
                order: novel ? (fields(item.contextConfig).budgetPriority ?? 0) : item.weight,
                disable: !item.enabled,
                addMemo: novel ? !!string(comment).trim() : !!comment,
            };
        }
    }
    return asBook({ entries });
}

async function pngBook(file: File) {
    const { default: extract } = await import('png-chunks-extract');
    const { decode } = await import('png-chunk-text');
    for (const chunk of extract(new Uint8Array(await file.arrayBuffer()))) {
        if (chunk.name !== 'tEXt') continue;
        const { keyword, text } = decode(chunk.data);
        if (keyword === 'naidata') return atob(text);
    }
    throw new Error('This PNG has no embedded NovelAI book.');
}

export async function readBook(file: File) {
    const png = /\.png$/i.test(file.name);
    const raw: unknown = JSON.parse(await (png ? pngBook(file) : file.text()));
    const book = importBook(raw);
    return { book, converted: png || book !== raw };
}
