import { expect, test, vi } from 'vitest';
import samples from '../fixtures/token-counts.json' with { type: 'json' };
import { getTokenCount, messageTokens, inputBudget, retryBudget, trimTokens } from '../../public/scripts/tokenizers.js';

vi.mock('../../public/lib.js', () => import('tokenx'));
vi.mock('../../public/scripts/openai.js', () => ({ getChatCompletionModel: () => 'gpt-4o' }));

// Exact counts from the pre-removal tiktoken, SentencePiece and web-tokenizers
// packages. Scenes 0-1 trained the rates and scenes 2-3 measure them. The old
// Claude and Gemma files are proxies, not current Claude or Gemini tokenizers.
test('estimates stay stable across scripts, prompt formats and model families', () => {
    const families = ['openai', 'claude', 'gemini', 'mistral', 'open', 'unknown'];
    let low = 0;
    for (const { text, train, ref, expected } of samples) {
        const estimates = families.map((family) => getTokenCount(text, family));
        expect(estimates).toEqual(expected);
        if (!train) {
            const exact = [
                ref.o200k,
                ref.cl100k,
                ref.claude,
                ref.gemma,
                ref.mistral,
                ref.llama,
                ref.llama3,
                ref.yi,
                ref.jamba,
            ];
            const indices = [0, 0, 1, 2, 3, 4, 4, 4, 4];
            low += exact.filter((count, i) => estimates[indices[i]] < count).length;
        }
    }
    expect(low).toBeLessThanOrEqual(118);
});

test('counts role, name and framing without treating media as text', () => {
    expect(messageTokens({ role: 'user', name: 'test', content: 'hi' })).toBe(7);
    expect(messageTokens({ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:abcd' } }] })).toBe(4);
});

test('only reserves a margin near a limit or when the limit is unknown', () => {
    expect(inputBudget(1000, 100, 2000)).toBe(900);
    expect(inputBudget(1000, 100, 1100)).toBe(792);
    expect(inputBudget(1000, 100, null, 'unknown')).toBe(765);
    expect(inputBudget(10, 9, null)).toBe(0);
});

test('a provider overrun scales the sent estimate, reserving output when reported in the total', () => {
    expect(retryBudget('maximum context length is 4,096 tokens. You requested 5120 tokens', 1000, 1024)).toBe(712);
    expect(retryBudget('prompt is too long: 250000 tokens > 200000 maximum', 1000, 1024)).toBe(760);
    expect(retryBudget('context_length_exceeded', 1000, 1024)).toBe(750);
    expect(retryBudget('rate limit exceeded', 1000, 1024)).toBeNull();
});

test('slices stay within budget even when the cut changes a segment rate', () => {
    for (const text of [
        'A👨‍👩‍👧‍👦bcdefghijklmnopqrstuvwxyz',
        'Приветhello世界',
        'สวัสดีค่ะ',
        'めがね👩🏿‍🚀🚀',
        'abcdefé333333333333',
    ]) {
        for (let limit = 1; limit < getTokenCount(text); limit++) {
            for (const start of [true, false]) {
                const part = trimTokens(text, limit, start);
                expect(getTokenCount(part)).toBeLessThanOrEqual(limit);
                expect(start ? text.startsWith(part) : text.endsWith(part)).toBe(true);
                expect(part.isWellFormed()).toBe(true);
            }
        }
    }
});
