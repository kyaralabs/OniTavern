import { expect, test } from 'vitest';
import { latestSummary, rawSummary, summaryChanges, summaryDue, summarySettings } from './summary.ts';

test('changing the summary schedule leaves old and missing settings untouched', () => {
    const memory = { position: '2', longMemoryLength: 128, promptInterval: 0 };
    const saved = { extension_settings: { memory } };
    const original = summarySettings(saved);
    expect(original.position).toBe(2);
    expect(summaryChanges(saved, original, { ...original, memoryFrozen: true })).toEqual({
        extension_settings: { memory: { ...memory, memoryFrozen: true } },
    });
});

test('word triggers can shorten the interval only after the chat reaches the first interval', () => {
    const settings = { ...summarySettings({}), promptInterval: 3, promptForceWords: 2 };
    const rows = [{ extra: { memory: 'At sea.' } }, { mes: 'Due north.' }];
    expect(summaryDue(rows, settings)).toBe(false);
    expect(summaryDue([{}, ...rows], settings)).toBe(true);
    expect(summaryDue([{}, ...rows], { ...settings, promptInterval: 0 })).toBe(false);
});

test('raw summaries charge the prompt and previous summary, skip hidden rows and leave the last reply alone', () => {
    const rows = [
        { extra: { memory: 'At sea.' } },
        { is_system: true, mes: 'Hidden' },
        { name: 'Ivy', mes: 'North?' },
        { name: 'Vela', mes: 'Yes.' },
        { name: 'Ivy', mes: 'Thanks.', extra: { memory: 'Last' } },
    ];
    const summary = 'At sea.\n\nIvy:\nNorth?';
    const budget = ('Prompt\n\n' + summary).length;
    const count = (text: string) => text.length;
    const settings = summarySettings({});
    expect(latestSummary(rows)).toEqual({ index: 0, value: 'At sea.' });
    expect(rawSummary(rows, settings, 'Prompt', budget - 1, count)).toBeUndefined();
    expect(rawSummary(rows, settings, 'Prompt', budget, count)).toEqual({ index: 2, text: summary });
    expect(rawSummary(rows, settings, 'Prompt', 100, count)?.index).toBe(3);
});
