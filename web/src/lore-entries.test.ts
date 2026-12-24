import { expect, test } from 'vitest';
import {
    asBook,
    deleteEntry,
    duplicateEntry,
    editEntry,
    entryById,
    moveEntry,
    readBook,
    reorderEntries,
    splitKeywords,
} from './lore-entries.ts';

test('key separators skip empty items and keep commas inside slash-delimited regexes', () => {
    expect(splitKeywords('oak,/a,b\\/c/i, ,left/right, tree')).toEqual(['oak', '/a,b\\/c/i', 'left/right', 'tree']);
});

test('native imports preserve array order and sparse fields, even when IDs differ from indices', async () => {
    const first = { uid: 3, content: 'Old', extra: { custom: true }, order: 25 };
    const second = { uid: 0, order: 5 };
    const raw = {
        title: 'Town',
        entries: [first, second],
        originalData: { entries: [{ id: 3, extensions: { custom: true } }] },
    };
    const { book, converted } = await readBook(new File([JSON.stringify(raw)], 'Town.json'));
    expect(converted).toBe(false);
    expect(JSON.stringify(book)).toBe(JSON.stringify(raw));

    editEntry(book, { ...first, content: 'New', position: 4, disable: true });
    reorderEntries(book, [second, first]);
    expect(book.entries).toEqual([
        { ...first, content: 'New', position: 4, disable: true, displayIndex: 1 },
        { ...second, displayIndex: 0 },
    ]);
    expect(book.originalData).toEqual({
        entries: [
            {
                id: 3,
                content: 'New',
                position: 'after_char',
                enabled: false,
                extensions: { custom: true, position: 4, display_index: 1 },
            },
        ],
    });
    deleteEntry(book, first);
    expect(book.entries).toEqual([{ ...second, displayIndex: 0 }]);
    expect(book.originalData).toEqual({ entries: [] });
});

test('duplicates keep their display position while moves append in the destination and preserve prompt order', () => {
    const book = asBook({ entries: { 0: { uid: 0, displayIndex: 6 }, 2: { uid: 2, displayIndex: 3 } } });
    const source = { uid: 0, order: 50, displayIndex: 4, key: ['town'] };
    const copy = duplicateEntry(book, source);
    expect(copy).toMatchObject({ ...source, uid: 1 });
    expect(copy.key).not.toBe(source.key);
    editEntry(book, moveEntry(book, source));
    expect(entryById(book, 1)).toEqual({ ...source, uid: 1, displayIndex: 7 });
    expect(entryById(book, 0)).toEqual({ uid: 0, displayIndex: 6 });
});
