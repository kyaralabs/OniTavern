import EventSourceStream, { getEventSourceStream } from './sse-stream.js';
import { getStreamingReply, parseChatCompletionLogprobs } from './streaming-reply.js';
import { parseToolCalls } from './tool-call-deltas.js';
import { retryBudget } from './tokenizers.js';

/**
 * @typedef {import('./generation-parameters.js').GenerationRequest} GenerationRequest
 * @typedef {import('./streaming-reply.js').StreamState} StreamState
 * @typedef {import('./streaming-reply.js').TokenLogprobs} TokenLogprobs
 * @typedef {import('./tool-call-deltas.js').ToolCall} ToolCall
 * @typedef {import('./streaming-reply.js').StreamFrame & import('./tool-call-deltas.js').ToolCallChunk & import('./tokenizers.js').UsageFrame & {error?: unknown, detail?: unknown}} ProviderFrame
 * @typedef {{text: string, swipes: string[], state: StreamState}} StreamResponse
 * @typedef {StreamResponse & {toolCalls: ToolCall[][], logprobs: TokenLogprobs[] | null}} ChatStreamResponse
 * @typedef {() => AsyncGenerator<ChatStreamResponse>} ChatStream
 * @typedef {{rawPrompt: GenerationRequest['messages'], oaiConversationTokens: number, oaiTotalTokens: number, reportedPromptTokens?: number}} PromptUsage
 */

/**
 * @typedef {object} RequestInputs
 * @property {import('./generation-parameters.js').ChatCompletionSettings} settings
 * @property {import('./sse-stream.js').StreamingPacing} pacing
 * @property {(body: GenerationRequest, signal: AbortSignal) => Promise<Response>} send
 * @property {WeakMap<object, {tokens: number, optional: boolean}>} promptParts
 * @property {() => number} requestTokens
 * @property {ReturnType<typeof import('./tokenizers.js').createTokenCounter>['trackPromptUsage']} trackPromptUsage
 * @property {() => void} saveSettingsDebounced
 * @property {() => boolean} isToolCallingSupported
 * @property {(url: string) => boolean} isDataURL
 * @property {(data: object, response: Response) => string} getChatCompletionErrorMessage
 * @property {(data: object) => void} checkQuotaError
 * @property {(data: object) => void} checkModerationError
 * @property {(message: string) => void} onRetry
 * @property {(message: string, contextError: boolean) => void} onError
 * @property {(logprobs: TokenLogprobs[] | null) => void} onLogprobs
 */

/**
 * @param {Awaited<ReturnType<typeof import('./generation-parameters.js').createGenerationParameters>>} parameters
 * @param {{type: string, signal: AbortSignal, itemized: PromptUsage | null, depth: number}} options
 * @param {RequestInputs} inputs
 */
export function requestChatCompletion(
    { generate_data, stream, canMultiSwipe },
    { type, signal, itemized, depth },
    inputs,
) {
    const { promptParts, requestTokens, trackPromptUsage, settings, getChatCompletionErrorMessage } = inputs;
    // Historical tool pairs are never marked optional. A live tool
    // continuation has already had side effects and must not retry.
    let canRetry = !depth;

    // Retry only the transport. Re-entering Generate would replay macros,
    // World Info activation, extension hooks and the user's send.
    /** @param {string} message */
    function retry(message) {
        const parts = generate_data.messages;
        const estimate =
            requestTokens() + parts.reduce((total, part) => total + (promptParts.get(part)?.tokens ?? 0), 0);
        const budget = retryBudget(
            message,
            estimate,
            /** @type {number} */ (generate_data.max_tokens ?? generate_data.max_completion_tokens),
        );
        if (budget !== null && canRetry && !signal.aborted) {
            canRetry = false;
            let removed = 0;
            const shorter = parts.filter((part) => {
                const info = promptParts.get(part);
                if (!info?.optional || estimate - removed <= budget) return true;
                removed += info.tokens;
                return false;
            });
            if (removed) {
                generate_data.messages = shorter;
                if (itemized) {
                    itemized.rawPrompt = shorter;
                    itemized.oaiConversationTokens -= removed;
                    itemized.oaiTotalTokens -= removed;
                }
                inputs.onRetry(message);
                return;
            }
        }
        inputs.onError(message, budget !== null);
        throw new Error(message);
    }

    return request();

    /** @returns {Promise<ChatStream | Record<string, unknown>>} */
    async function request() {
        const usage = trackPromptUsage(generate_data);
        function finish() {
            if (signal.aborted || !usage.tokens) return;
            if (itemized) itemized.reportedPromptTokens = usage.tokens;
            if (!response.headers.has('X-Prompt-Transformed') && usage.learn()) inputs.saveSettingsDebounced();
        }

        const response = await inputs.send(generate_data, signal);

        if (!response.ok) {
            const text = await response.text();
            let data;
            try {
                data = JSON.parse(text);
            } catch {
                data = text;
            }
            retry(getChatCompletionErrorMessage(data, response));
            return request();
        }
        if (stream) {
            const reader = streamReader(response, getEventSourceStream(inputs.pacing));
            return async function* streamData() {
                let text = '';
                /** @type {string[]} */
                const swipes = [];
                /** @type {ToolCall[][]} */
                const toolCalls = [];
                const state = createStreamState();
                while (true) {
                    const { done, value } = await reader.read();
                    if (done || value.data === '[DONE]') {
                        finish();
                        return;
                    }
                    /** @type {ProviderFrame} */
                    const parsed = JSON.parse(value.data);
                    if (parsed.error || parsed.detail || typeof parsed.message === 'string') {
                        await reader.cancel();
                        retry(getChatCompletionErrorMessage(parsed, response));
                        const next = /** @type {ChatStream} */ (await request());
                        yield* next();
                        return;
                    }

                    usage.read(parsed);
                    if (parsed.usage && parsed.choices?.length === 0) continue;
                    // A provider can interleave individual choices or send several in one event.
                    const choices = canMultiSwipe && Array.isArray(parsed.choices) ? parsed.choices : undefined;
                    const count = choices?.length || 1;
                    for (let i = 0; i < count; i++) {
                        const index = choices?.[i]?.index ?? i;
                        const chunk = getStreamingReply(
                            choices && count > 1 ? { choices: [choices[i]] } : parsed,
                            state,
                            settings.chat_completion_source,
                            index === 0 && settings.show_thoughts,
                            inputs.isDataURL,
                        );
                        if (index > 0) swipes[index - 1] = (swipes[index - 1] ?? '') + chunk;
                        else text += chunk;
                    }

                    if (inputs.isToolCallingSupported()) parseToolCalls(toolCalls, parsed, state.toolSignatures);
                    if (
                        text ||
                        state.reasoning ||
                        state.images.length ||
                        swipes.some(Boolean) ||
                        toolCalls.length ||
                        parsed?.choices?.some(
                            (choice) =>
                                choice.delta?.tool_calls ||
                                choice.delta?.function_call ||
                                choice.delta?.reasoning ||
                                choice.delta?.reasoning_content,
                        ) ||
                        parsed?.delta?.thinking ||
                        parsed?.candidates?.some((candidate) => candidate.content?.parts?.length) ||
                        parsed?.content_block?.type === 'tool_use'
                    )
                        canRetry = false;

                    yield {
                        text,
                        swipes,
                        logprobs: parseChatCompletionLogprobs(parsed, settings),
                        toolCalls,
                        state,
                    };
                }
            };
        } else {
            const data = await response.json();

            inputs.checkQuotaError(data);
            inputs.checkModerationError(data);

            if (data.error || data.detail) {
                retry(getChatCompletionErrorMessage(data, response));
                return request();
            }

            usage.read(data);
            finish();
            if (type !== 'quiet') {
                inputs.onLogprobs(parseChatCompletionLogprobs(data, settings));
            }

            return data;
        }
    }
}

/** @returns {StreamState} */
function createStreamState() {
    return { reasoning: '', images: [], signature: '', toolSignatures: {} };
}

/**
 * @param {Response} response
 * @param {EventSourceStream} stream
 */
function streamReader(response, stream) {
    const body = /** @type {NonNullable<Response['body']>} */ (response.body);
    return body.pipeThrough(stream).getReader();
}

/**
 * Profile requests always include thoughts and run without display pacing or context retries.
 * @param {Response} response
 * @param {object} inputs
 * @param {() => string} inputs.getSource
 * @param {(rawData: string) => void} inputs.checkError
 * @param {(url: string) => boolean} inputs.isDataURL
 * @returns {() => AsyncGenerator<StreamResponse>}
 */
export function readProfileStream(response, { getSource, checkError, isDataURL }) {
    const reader = streamReader(response, new EventSourceStream());
    return async function* streamData() {
        let text = '';
        /** @type {string[]} */
        const swipes = [];
        const state = createStreamState();
        while (true) {
            const { done, value } = await reader.read();
            if (done) return;
            const rawData = value.data;
            if (rawData === '[DONE]') return;
            checkError(rawData);
            const parsed = JSON.parse(rawData);

            const reply = getStreamingReply(parsed, state, getSource(), true, isDataURL);
            if (Array.isArray(parsed?.choices) && parsed?.choices?.[0]?.index > 0) {
                const swipeIndex = parsed.choices[0].index - 1;
                swipes[swipeIndex] = (swipes[swipeIndex] || '') + reply;
            } else {
                text += reply;
            }

            yield { text, swipes, state };
        }
    };
}
