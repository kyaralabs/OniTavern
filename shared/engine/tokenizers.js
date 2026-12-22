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
        { pattern: /[äöüß]/iu, averageCharsPerToken: 1.2 },
        { pattern: /[à-öø-ÿœ]/iu, averageCharsPerToken: 1.7 },
    ],
};

/** @type {Record<string, number>} */
const factors = { openai: 1, claude: 1.05, gemini: 1, mistral: 1.1, open: 1.15, unknown: 1.1 };

const minRatio = 0.25;
const maxRatio = 2.5;

/**
 * @typedef {{role: string, content?: unknown, name?: string, tool_calls?: unknown, reasoning?: string | null, tool_call_id?: string, function_call?: unknown}} TokenMessage
 * @typedef {{chat_completion_source: string, token_estimates?: Record<string, {ratio: number, samples: number}>}} TokenSettings
 */

/**
 * @param {object} inputs
 * @param {typeof import('tokenx').estimateTokenCount} inputs.estimateTokenCount
 * @param {typeof import('tokenx').sliceByTokens} inputs.sliceByTokens
 * @param {() => string | null} inputs.getChatCompletionModel
 * @param {() => TokenSettings} inputs.getSettings
 */
export function createTokenCounter({ estimateTokenCount, sliceByTokens, getChatCompletionModel, getSettings }) {
    function modelFamily(model = getChatCompletionModel()) {
        const id = /** @type {string} */ (String(model).split('/').pop()).toLowerCase();
        if (id.startsWith('gpt-oss')) return 'open';
        if (/^(chatgpt|gpt-|o[134]\b)/.test(id)) return 'openai';
        if (id.startsWith('claude')) return 'claude';
        if (id.startsWith('gemini')) return 'gemini';
        if (/^(mixtral|mistral|codestral|ministral)/.test(id)) return 'mistral';
        if (/^(meta-)?(llama|qwen|gemma|deepseek|yi-|jamba|glm-)/.test(id)) return 'open';
        return 'unknown';
    }

    function correction(source = getSettings().chat_completion_source, model = getChatCompletionModel()) {
        const entry = getSettings().token_estimates?.[JSON.stringify([source, model])];
        if (
            entry &&
            Number.isFinite(entry.ratio) &&
            entry.ratio >= minRatio &&
            entry.ratio <= maxRatio &&
            Number.isSafeInteger(entry.samples) &&
            entry.samples > 0
        )
            return entry;
        return { ratio: 1, samples: 0 };
    }

    function tokenFactor(family = modelFamily()) {
        return factors[family] * correction().ratio;
    }

    /** @param {unknown} text */
    function getTokenCount(text, factor = tokenFactor()) {
        return typeof text === 'string' ? Math.ceil(estimateTokenCount(text, options) * factor) : 0;
    }

    function requestTokens() {
        return Math.ceil(3 * correction().ratio);
    }

    // Apply the ratio to the same subtotal we learned from, including framing.
    // Message.addImage and the other media methods add their costs separately.
    /** @param {TokenMessage} message */
    function messageTokens(message) {
        return Math.ceil(baseMessageTokens(message, factors[modelFamily()]) * correction().ratio);
    }

    /**
     * @param {TokenMessage} message
     * @param {number} factor
     */
    function baseMessageTokens({ role, content = '', name = '', tool_calls = '', reasoning = '' }, factor) {
        return (
            3 +
            getTokenCount(role, factor) +
            getTokenCount(content, factor) +
            (name ? 1 + getTokenCount(name, factor) : 0) +
            getTokenCount(tool_calls, factor) +
            getTokenCount(reasoning, factor)
        );
    }

    // Measure the messages actually sent, including a retry's shorter history.
    // The denominator must never include a previously learned correction.
    /**
     * @param {object} request
     * @param {string} request.chat_completion_source
     * @param {string | null} request.model
     * @param {TokenMessage[]} request.messages
     * @param {string} [request.custom_include_body]
     * @param {string} [request.custom_exclude_body]
     * @param {unknown[]} [request.tools]
     * @param {unknown} [request.json_schema]
     * @param {boolean} [request.enable_web_search]
     * @param {boolean} [request.request_images]
     * @param {string} [request.assistant_prefill]
     */
    function promptEstimate(request) {
        const { model, messages, chat_completion_source: source } = request;
        if (
            !source ||
            !model ||
            /(?:^|[/:_-])(auto|latest|default|free|or_website)$/i.test(model) ||
            request.custom_include_body ||
            request.custom_exclude_body ||
            request.tools?.length ||
            request.json_schema ||
            request.enable_web_search ||
            request.request_images ||
            request.assistant_prefill ||
            !Array.isArray(messages) ||
            !messages.length ||
            messages.some(
                (m) =>
                    typeof m.content !== 'string' ||
                    (m.name && ['claude', 'makersuite', 'vertexai', 'cohere', 'mistralai', 'xai'].includes(source)) ||
                    m.role === 'tool' ||
                    m.tool_calls ||
                    m.tool_call_id ||
                    m.function_call,
            )
        )
            return 0;
        const factor = factors[modelFamily(model)];
        return messages.reduce((total, message) => total + baseMessageTokens(message, factor), 3);
    }

    /**
     * @param {string} source
     * @param {string} model
     * @param {number} observed
     */
    function learnTokenRatio(source, model, observed) {
        const { ratio, samples } = correction(source, model);
        const bounded = Math.min(maxRatio, Math.max(minRatio, observed));
        // Start at the first observation so even a large script mismatch corrects
        // immediately. Later answers contribute a quarter of the moving average.
        const settings = getSettings();
        settings.token_estimates ??= {};
        settings.token_estimates[JSON.stringify([source, model])] = {
            ratio: samples ? 0.75 * ratio + 0.25 * bounded : bounded,
            samples: samples + 1,
        };
    }

    /**
     * @param {number} context
     * @param {number} response
     * @param {number | null} maximum
     */
    function inputBudget(context, response, maximum, family = modelFamily()) {
        const { ratio, samples } = correction();
        const calibrated = samples >= 3 && ratio > minRatio && ratio < maxRatio;
        const margin = calibrated ? 0.05 : family === 'unknown' ? 0.15 : 0.12;
        const input = Math.max(0, context - response);
        return maximum && context < maximum * (1 - margin) ? input : Math.floor(input * (1 - margin));
    }

    /**
     * @param {string} text
     * @param {number} limit
     * @param {boolean} keepStart
     */
    function trimTokens(text, limit, keepStart) {
        if (limit <= 0) return '';
        if (getTokenCount(text) <= limit) return text;

        const segments = new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text);
        // tokenx can cut inside a grapheme or change a segment's rate. Round inwards
        // and check the actual substring before returning it.
        const factor = tokenFactor();
        for (let budget = Math.ceil(limit / factor); budget > 0; budget--) {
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
            budget -= Math.floor(excess / factor);
        }
        return '';
    }

    return {
        modelFamily,
        tokenFactor,
        getTokenCount,
        requestTokens,
        messageTokens,
        promptEstimate,
        learnTokenRatio,
        inputBudget,
        trimTokens,
    };
}

/**
 * Convert the provider's observed overrun to the same units as our estimate.
 * @param {string} error
 * @param {number} estimate
 * @param {number} response
 */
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
