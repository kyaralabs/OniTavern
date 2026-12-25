import EventSourceStream, { getEventSourceStream, type StreamingPacing } from './sse-stream.ts';
import {
    getStreamingReply,
    parseChatCompletionLogprobs,
    type StreamFrame,
    type StreamState,
    type TokenLogprobs,
} from './streaming-reply.ts';
import { parseToolCalls, type ToolCall, type ToolCallChunk } from './tool-call-deltas.ts';
import { retryBudget, type createTokenCounter, type UsageFrame } from './tokenizers.ts';
import type { ChatCompletionSettings, createGenerationParameters, GenerationRequest } from './generation-parameters.ts';

export type ProviderFrame = StreamFrame & ToolCallChunk & UsageFrame & { error?: unknown; detail?: unknown };
export type StreamResponse = { text: string; swipes: string[]; state: StreamState };
export type ChatStreamResponse = StreamResponse & { toolCalls: ToolCall[][]; logprobs: TokenLogprobs[] | null };
export type ChatStream = () => AsyncGenerator<ChatStreamResponse>;
export type PromptUsage = {
    rawPrompt: GenerationRequest['messages'];
    oaiConversationTokens: number;
    oaiTotalTokens: number;
    reportedPromptTokens?: number;
};

export type RequestInputs = {
    settings: ChatCompletionSettings;
    pacing: StreamingPacing;
    send: (body: GenerationRequest, signal: AbortSignal) => Promise<Response>;
    promptParts: WeakMap<object, { tokens: number; optional: boolean }>;
    requestTokens: () => number;
    trackPromptUsage: ReturnType<typeof createTokenCounter>['trackPromptUsage'];
    saveSettingsDebounced: () => void;
    isToolCallingSupported: () => boolean;
    isDataURL: (url: string) => boolean;
    getChatCompletionErrorMessage: (data: object, response: Response) => string;
    checkQuotaError: (data: object) => void;
    checkModerationError: (data: object) => void;
    onRetry: (message: string) => void;
    onError: (message: string, contextError: boolean) => void;
    onLogprobs: (logprobs: TokenLogprobs[] | null) => void;
};

export function requestChatCompletion(
    { generate_data, stream, canMultiSwipe }: Awaited<ReturnType<typeof createGenerationParameters>>,
    {
        type,
        signal,
        itemized,
        depth,
    }: { type: string; signal: AbortSignal; itemized: PromptUsage | null; depth: number },
    inputs: RequestInputs,
) {
    const { promptParts, requestTokens, trackPromptUsage, settings, getChatCompletionErrorMessage } = inputs;
    // Historical tool pairs are never marked optional. A live tool
    // continuation has already had side effects and must not retry.
    let canRetry = !depth;

    // Retry only the transport. Re-entering Generate would replay macros,
    // World Info activation, extension hooks and the user's send.

    function retry(message: string) {
        const parts = generate_data.messages;
        const estimate =
            requestTokens() + parts.reduce((total, part) => total + (promptParts.get(part)?.tokens ?? 0), 0);
        const budget = retryBudget(
            message,
            estimate,
            (generate_data.max_tokens ?? generate_data.max_completion_tokens) as number,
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

    async function request(): Promise<ChatStream | Record<string, unknown>> {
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

                const swipes: string[] = [];

                const toolCalls: ToolCall[][] = [];
                const state = createStreamState();
                while (true) {
                    const { done, value } = await reader.read();
                    if (done || value.data === '[DONE]') {
                        finish();
                        return;
                    }

                    const parsed: ProviderFrame = JSON.parse(value.data);
                    if (parsed.error || parsed.detail || typeof parsed.message === 'string') {
                        await reader.cancel();
                        retry(getChatCompletionErrorMessage(parsed, response));
                        const next = (await request()) as ChatStream;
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

function createStreamState(): StreamState {
    return { reasoning: '', images: [], signature: '', toolSignatures: {} };
}

function streamReader(response: Response, stream: EventSourceStream) {
    const body = response.body as NonNullable<Response['body']>;
    return body.pipeThrough(stream).getReader();
}

/** Profile requests always include thoughts and run without display pacing or context retries. */
export function readProfileStream(
    response: Response,
    {
        getSource,
        checkError,
        isDataURL,
    }: {
        getSource: () => string;
        checkError: (rawData: string) => void;
        isDataURL: (url: string) => boolean;
    },
): () => AsyncGenerator<StreamResponse> {
    const reader = streamReader(response, new EventSourceStream());
    return async function* streamData() {
        let text = '';

        const swipes: string[] = [];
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
