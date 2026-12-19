import { estimateTokenCount, sliceByTokens } from '../lib.js';
import { getChatCompletionModel } from './openai.js';

// Characters per token. Fitted on the training scenes in tests/fixtures/token-counts.json.
// A segment gets the first matching rate, so kana must precede Han.
const options = {
    defaultCharsPerToken: 4,
    languageConfigs: [
        { pattern: /\p{Script=Thai}/u, averageCharsPerToken: 0.45 },
        {
            pattern: /[\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\p{Script=Tibetan}]/u,
            averageCharsPerToken: 0.35,
        },
        { pattern: /[\u0900-\u0dff]/u, averageCharsPerToken: 0.45 },
        { pattern: /\p{Script=Cyrillic}/u, averageCharsPerToken: 1.8 },
        { pattern: /\p{Script=Arabic}/u, averageCharsPerToken: 1 },
        { pattern: /\p{Script=Hebrew}/u, averageCharsPerToken: 0.6 },
        { pattern: /\p{Script=Hangul}/u, averageCharsPerToken: 0.45 },
        { pattern: /[\p{Script=Hiragana}\p{Script=Katakana}]/u, averageCharsPerToken: 0.8 },
        { pattern: /\p{Script=Han}/u, averageCharsPerToken: 0.7 },
        { pattern: /[áéíóúñ]/iu, averageCharsPerToken: 1.3 },
    ],
};

export function modelFamily(model = getChatCompletionModel()) {
    const id = String(model).split('/').pop().toLowerCase();
    if (id.startsWith('gpt-oss')) return 'open';
    if (/^(chatgpt|gpt-|o[134]\b)/.test(id)) return 'openai';
    if (id.startsWith('claude')) return 'claude';
    if (id.startsWith('gemini')) return 'gemini';
    if (/^(mixtral|mistral|codestral|ministral)/.test(id)) return 'mistral';
    if (/^(meta-)?(llama|qwen|gemma|deepseek|yi-|jamba|glm-)/.test(id)) return 'open';
    return 'unknown';
}

const factors = { openai: 1, claude: 1.05, gemini: 1, mistral: 1.1, open: 1.15, unknown: 1.1 };

export function getTokenCount(text, family = modelFamily()) {
    return typeof text === 'string' ? Math.ceil(estimateTokenCount(text, options) * factors[family]) : 0;
}

// Media is charged separately by Message.addImage etc. Never tokenize data URLs.
/** @param {{role:string,content?:string | any[], name?:string, tool_calls?:string, reasoning?:string}} message */
export function messageTokens({ role, content = '', name = '', tool_calls = '', reasoning = '' }) {
    return (
        3 +
        getTokenCount(role) +
        getTokenCount(content) +
        (name ? 1 + getTokenCount(name) : 0) +
        getTokenCount(tool_calls) +
        getTokenCount(reasoning)
    );
}

export function inputBudget(context, response, maximum, family = modelFamily()) {
    const margin = family === 'unknown' ? 0.15 : 0.12;
    const input = Math.max(0, context - response);
    return maximum && context < maximum * (1 - margin) ? input : Math.floor(input * (1 - margin));
}

export function trimTokens(text, limit, keepStart) {
    if (limit <= 0) return '';
    if (getTokenCount(text) <= limit) return text;

    const segments = new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text);
    // tokenx can cut inside a grapheme or change a segment's rate. Round inwards
    // and check the actual substring before returning it.
    for (let budget = Math.ceil(limit / factors[modelFamily()]); budget > 0; budget--) {
        const part = keepStart
            ? sliceByTokens(text, 0, budget, options)
            : sliceByTokens(text, -budget, undefined, options);
        const edge = keepStart ? part.length : text.length - part.length;
        const segment = segments.containing(edge);
        const cut =
            !segment || segment.index === edge ? edge : segment.index + (keepStart ? 0 : segment.segment.length);
        const result = keepStart ? text.slice(0, cut) : text.slice(cut);
        const excess = getTokenCount(result) - limit;
        if (excess <= 0) return result;
        budget -= Math.floor(excess / factors[modelFamily()]);
    }
    return '';
}

// Convert the provider's observed overrun to the same units as our estimate.
export function retryBudget(error, estimate, response) {
    const message = error.replace(/(\d),(?=\d{3}\b)/g, '$1');
    if (/rate limit|tokens per min|requests per min/i.test(message)) return null;
    if (
        !/context_length_exceeded|(?:maximum|max) context length|exceed(?:ed|s)? (?:the )?(?:available |maximum )?context|context (?:window|length|size|limit).*(?:exceed|too (?:long|large))|(?:prompt|input|request|messages?).*(?:too (?:long|large)|exceeds?.*(?:token|context))|too many (?:input )?tokens/i.test(
            message,
        )
    )
        return null;

    const pair = message.match(/(\d+) tokens?\s*>\s*(\d+)/i);
    const limit = Number(pair?.[2] ?? message.match(/(?:context length|limit|maximum allowed)[^\d]*(\d+)/i)?.[1]);
    const size = Number(
        pair?.[1] ?? message.match(/(?:requested|resulted in|input token count|prompt length)[^\d]*(\d+)/i)?.[1],
    );
    if (limit > 0 && size > limit) {
        const output = /requested/i.test(message) ? response : 0;
        return Math.floor((estimate * 0.95 * Math.max(0, limit - output)) / (size - output));
    }
    return Math.floor(estimate * 0.75);
}
