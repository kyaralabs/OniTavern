import { afterEach, expect, test, vi } from 'vitest';
import samples from '../fixtures/token-counts.json' with { type: 'json' };
import { retryBudget } from '#shared/tokenizers.js';
import {
    tokenFactor,
    getTokenCount,
    messageTokens,
    requestTokens,
    inputBudget,
    trackPromptUsage,
    trimTokens,
} from '../../public/scripts/tokenizers.js';

vi.mock('../../public/lib.js', () => import('tokenx'));
const settings = vi.hoisted(() => ({ chat_completion_source: 'openai', token_estimates: {} }));
vi.mock('../../public/scripts/openai.js', () => ({ getChatCompletionModel: () => 'gpt-4o', oai_settings: settings }));
afterEach(() => {
    settings.token_estimates = {};
});

// Exact counts from the pre-removal tiktoken, SentencePiece and web-tokenizers
// packages. Only rows marked train were used to fit rates. The old
// Claude and Gemma files are proxies, not current Claude or Gemini tokenizers.
test('estimates stay stable across scripts, prompt formats and model families', () => {
    const families = ['openai', 'claude', 'gemini', 'mistral', 'open', 'unknown'];
    let low = 0;
    const latin = new Map();
    const scenes = new Map();
    for (const { lang, scene, text, train, ref, expected } of samples) {
        const estimates = families.map((family) => getTokenCount(text, tokenFactor(family)));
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
            const counts = indices.map((i) => estimates[i]);
            if (['es', 'fr', 'pt', 'de'].includes(lang)) {
                const errors = latin.get(lang) ?? [];
                const key = lang + '/' + scene;
                const totals = scenes.get(key) ?? exact.map(() => [3, 3]);
                exact.forEach((value, i) => {
                    errors.push(Math.abs(counts[i] / value - 1));
                    // Count each scene as a request of user turns, with framing on both sides.
                    totals[i][0] += counts[i] + 4;
                    totals[i][1] += value + 4;
                });
                latin.set(lang, errors);
                scenes.set(key, totals);
            } else {
                low += exact.filter((count, i) => counts[i] < count).length;
            }
        }
    }
    expect(low).toBeLessThanOrEqual(118);
    // Compare the reserve to a whole conversation, since a single short
    // sentence can swing by more than 12% in either direction.
    expect(latin.size).toBe(4);
    for (const errors of latin.values()) {
        errors.sort((a, b) => a - b);
        expect(errors[Math.floor(errors.length / 2)]).toBeLessThanOrEqual(0.25);
    }
    for (const totals of scenes.values()) {
        for (const [estimate, exact] of totals) expect(estimate).toBeGreaterThanOrEqual(inputBudget(exact, 0, null));
    }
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

const request = {
    chat_completion_source: 'openai',
    model: 'gpt-4o',
    messages: [{ role: 'user', content: 'one two three' }],
};

test('learns per model from uncorrected requests, once per successful answer', () => {
    // 3 request + 3 message + 1 role + 3 text = 10 tokens, even after learning.
    const text = 'word '.repeat(100);
    for (let i = 0; i < 3; i++) {
        const usage = trackPromptUsage(request);
        usage.read({ model: 'gpt-4o-2024-08-06', usage: { prompt_tokens: 5 } });
        expect(usage.learn()).toBe(true);
        expect(getTokenCount(text)).toBe(50);
        expect(inputBudget(1000, 0, null)).toBe(i < 2 ? 880 : 950);
    }
    const usage = trackPromptUsage(request);
    usage.read({ usage: { prompt_tokens: 15 } });
    usage.learn();
    expect(getTokenCount(text)).toBe(75);
    expect(getTokenCount(trimTokens(text, 60, false))).toBeLessThanOrEqual(60);
    settings.chat_completion_source = 'custom';
    expect(getTokenCount(text)).toBe(100);
    settings.chat_completion_source = 'openai';
});

test.each([
    [1, 25],
    [1000, 250],
])('clamps a report of %i and keeps the full reserve', (tokens, expected) => {
    for (let i = 0; i < 3; i++) {
        const usage = trackPromptUsage(request);
        usage.read({ usage: { prompt_tokens: tokens } });
        usage.learn();
    }
    expect(getTokenCount('word '.repeat(100))).toBe(expected);
    expect(messageTokens({ role: 'user', content: 'hi', name: 'Jo' })).toBe(Math.ceil((7 * expected) / 100));
    expect(requestTokens()).toBe(Math.ceil((3 * expected) / 100));
    expect(inputBudget(1000, 0, null)).toBe(880);
});

test('Claude start and Gemini final frames retain input usage even when output usage follows', () => {
    const claude = trackPromptUsage({ ...request, chat_completion_source: 'claude', model: 'claude-sonnet-5' });
    claude.read({ message: { usage: { input_tokens: 360 } } });
    claude.read({ usage: { output_tokens: 40 } });
    expect(claude.tokens).toBe(360);
    expect(claude.learn()).toBe(true);
    const gemini = trackPromptUsage({ ...request, chat_completion_source: 'makersuite', model: 'gemini-3-pro' });
    gemini.read({ usageMetadata: { promptTokenCount: 123 } });
    expect(gemini.learn()).toBe(true);
    expect(gemini.tokens).toBe(123);
    expect(getTokenCount('one two three')).toBe(3);
});

test('ambiguous reports remain visible without training', () => {
    /** @type {[Partial<import('#shared/tokenizers.js').UsageRequest>, import('#shared/tokenizers.js').UsageFrame][]} */
    const cases = [
        [{ model: 'openrouter/auto' }, {}],
        [{ model: null }, {}],
        [{ messages: [{ role: 'user', content: [{ type: 'image_url' }] }] }, {}],
        [{ tools: [{}] }, {}],
        [{}, { model: 'other' }],
        [{}, { usage: { cache_read_input_tokens: 50 } }],
        [{}, { usage: { prompt_tokens_details: { cache_write_tokens: 50 } } }],
        [{}, { x_nanogpt_pricing: { cacheCost: 0.001 } }],
        [{}, { usage: { prompt_tokens_details: { cached_tokens: 10 } } }],
        [{}, { usageMetadata: { cachedContentTokenCount: 50 } }],
        [{}, { choices: [{ delta: { tool_calls: [{}] } }] }],
        [{}, { content_block: { type: 'tool_use' } }],
        [{}, { responseContent: { parts: [{ functionCall: {} }] } }],
    ];
    for (const [changes, frame] of cases) {
        const usage = trackPromptUsage({ ...request, ...changes });
        usage.read(frame);
        usage.read({ usage: { prompt_tokens: 42 } });
        expect(usage.tokens).toBe(42);
        expect(usage.learn()).toBe(false);
    }
    expect(settings.token_estimates).toEqual({});
});

test('OpenRouter can learn with middle-out enabled only when the router confirms an unmodified prompt', () => {
    const model = 'openai/gpt-4o';
    const sent = { ...request, model, chat_completion_source: 'openrouter', middleout: 'on' };
    const direct = { requested: model, strategy: 'direct' };
    const frame = { model, usage: { prompt_tokens: 12 } };
    const plain = trackPromptUsage(sent);
    plain.read({ ...frame, openrouter_metadata: direct });
    expect(plain.learn()).toBe(true);
    for (const metadata of [
        undefined, // cache replay
        { ...direct, strategy: 'fallback' },
        { ...direct, requested: 'openrouter/auto' },
        { ...direct, pipeline: [{ type: 'context_compression' }] },
        { ...direct, pipeline: [{ type: 'guardrail' }] },
    ]) {
        const streamed = trackPromptUsage(sent);
        streamed.read(frame);
        streamed.read({ openrouter_metadata: metadata });
        expect(streamed.tokens).toBe(12);
        expect(streamed.learn()).toBe(false);
    }
    const streamed = trackPromptUsage(sent);
    streamed.read(frame);
    streamed.read({ openrouter_metadata: { ...direct, pipeline: [] } });
    expect(streamed.learn()).toBe(true);
});

test('Groq final frames can carry usage under x_groq', () => {
    const usage = trackPromptUsage({ ...request, chat_completion_source: 'groq' });
    usage.read({ x_groq: { usage: { prompt_tokens: 17 } } });
    expect(usage.tokens).toBe(17);
    expect(usage.learn()).toBe(true);
});
