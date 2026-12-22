import { expect, test } from 'vitest';
import {
    addWorldInfoToAuthorsNote,
    buildWorldInfoPrompt,
    world_info_position as position,
} from '../../public/scripts/world-info-prompt.js';

test('world info assembles each position without reordering the activated entries', () => {
    const entries = [
        { position: position.before, order: 10, content: 'First' },
        { position: position.before, order: 30, content: 'Last' },
        { position: position.before, order: 10, content: 'Tied' },
        { position: position.after, order: 20, content: 'After' },
        { position: position.EMBottom, order: 20, content: 'Outro' },
        { position: position.EMTop, order: 10, content: 'Intro' },
        { position: position.ANTop, order: 10, content: 'Above' },
        { position: position.ANBottom, order: 20, content: 'Below' },
        { position: position.outlet, order: 10, outletName: 'weather', content: 'Rain' },
        { position: position.outlet, order: 20, outletName: 'weather', content: 'Wind' },
    ];
    const original = structuredClone(entries);
    const prompt = buildWorldInfoPrompt(entries, 0);
    expect(entries).toEqual(original);
    expect(prompt).toEqual({
        worldInfoBefore: 'Tied\nFirst\nLast',
        worldInfoAfter: 'After',
        worldInfoString: 'Tied\nFirst\nLastAfter',
        worldInfoExamples: [
            { position: 0, content: 'Intro' },
            { position: 1, content: 'Outro' },
        ],
        worldInfoDepth: [],
        anBefore: ['Above'],
        anAfter: ['Below'],
        outletEntries: { weather: ['Rain', 'Wind'] },
    });
    expect(addWorldInfoToAuthorsNote('Note', prompt)).toBe('Above\nNote\nBelow');
});

test('depth and role group the transformed entries, including depth zero and the default system role', () => {
    const entries = [
        { position: position.atDepth, order: 5, depth: 0, content: 'A' },
        { position: position.atDepth, order: 10, depth: 0, role: 0, content: 'B' },
        { position: position.atDepth, order: 15, depth: 0, role: 1, content: 'C' },
        { position: position.atDepth, order: 20, depth: 4, content: 'D' },
        { position: position.atDepth, order: 1, content: 'E' },
        { position: position.after, order: 10, content: 'Story' },
        { position: position.before, order: 5, content: 'Omit' },
    ];
    const prompt = buildWorldInfoPrompt(entries, 0, (text, depth) => (text === 'Omit' ? '' : `${text}/${depth}`));
    expect(prompt.worldInfoDepth).toEqual([
        { depth: 4, role: 0, entries: ['E/4', 'D/4'] },
        { depth: 0, role: 1, entries: ['C/0'] },
        { depth: 0, role: 0, entries: ['A/0', 'B/0'] },
    ]);
    expect(prompt.worldInfoBefore).toBe('');
    expect(prompt.worldInfoAfter).toBe('Story/null');
});

test("no active lore leaves the Author's Note unchanged", () => {
    const prompt = buildWorldInfoPrompt([], 0);
    expect(prompt.worldInfoString).toBe('');
    expect(addWorldInfoToAuthorsNote('\nNote\n', prompt)).toBe('\nNote\n');
});
