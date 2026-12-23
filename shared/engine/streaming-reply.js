import { chat_completion_sources } from './prompt-constants.js';
import { getChatCompletionModel } from './chat-completion-models.js';
import { textCompletionModels } from './generation-parameters.js';

/**
 * @typedef {{reasoning: string, images: string[], signature: string, toolSignatures: Record<string, string>}} StreamState
 * @typedef {[string, number]} Candidate A token and its log probability.
 * @typedef {{token: string, topLogprobs: Candidate[]}} TokenLogprobs
 * @typedef {{text?: string, thinking?: {text: string}[]}} MistralPart
 * @typedef {{text?: string, thought?: boolean, thoughtSignature?: string, inlineData?: {mimeType: string, data: string}}} GooglePart
 * @typedef {{token: string, logprob: number}} TokenProbability
 * @typedef {{tokens: string[], token_logprobs: number[], top_logprobs: Record<string, number>[]}} TextLogprobs
 * @typedef {{content?: (TokenProbability & {top_logprobs?: TokenProbability[]})[]} & Partial<TextLogprobs>} ProviderLogprobs
 */

/**
 * @typedef {object} ChoiceDelta
 * @property {string | MistralPart[]} [content]
 * @property {string} [reasoning]
 * @property {string} [reasoning_content]
 * @property {import('./tool-call-deltas.js').ToolCall[]} [tool_calls]
 * @property {unknown} [function_call]
 * @property {{type: string, id?: string, data?: string}[]} [reasoning_details]
 * @property {{type: string, image_url: {url: string}}[]} [images]
 */

/**
 * @typedef {object} StreamFrame
 * @property {{index?: number, text?: string, delta?: ChoiceDelta, message?: ChoiceDelta, logprobs?: ProviderLogprobs}[]} [choices]
 * @property {{text?: string, thinking?: string, message?: {content?: {text?: string}, tool_plan?: string}}} [delta]
 * @property {{content?: {parts?: GooglePart[]}}[]} [candidates]
 */

/** @param {MistralPart[]} parts */
export function joinTextParts(parts) {
    return parts
        .map((part) => part.text)
        .filter(Boolean)
        .join('');
}

/**
 * Extracts text and updates the accumulated reasoning, images and signatures.
 * @param {StreamFrame} data
 * @param {StreamState} state
 * @param {string} chat_completion_source
 * @param {boolean} show_thoughts
 * @param {(url: string) => boolean} isDataURL
 * @returns {string}
 */
export function getStreamingReply(data, state, chat_completion_source, show_thoughts, isDataURL) {
    if (chat_completion_source === chat_completion_sources.CLAUDE) {
        if (show_thoughts) {
            state.reasoning += data?.delta?.thinking || '';
        }
        return data?.delta?.text || '';
    } else if (
        [chat_completion_sources.MAKERSUITE, chat_completion_sources.VERTEXAI].includes(chat_completion_source)
    ) {
        let text = '';
        for (const part of data?.candidates?.[0]?.content?.parts ?? []) {
            if (part.inlineData && !part.thought) {
                const image = `data:${part.inlineData.mimeType};base64,${part.inlineData.data}`;
                if (isDataURL(image)) state.images.push(image);
            }
            if (typeof part.text !== 'string') continue;
            if (part.thoughtSignature) state.signature = part.thoughtSignature;
            if (!part.thought) text += part.text;
            else if (show_thoughts) state.reasoning += part.text;
        }
        return text;
    } else if (chat_completion_source === chat_completion_sources.COHERE) {
        return data?.delta?.message?.content?.text || data?.delta?.message?.tool_plan || '';
    } else if (
        chat_completion_source === chat_completion_sources.DEEPSEEK ||
        chat_completion_source === chat_completion_sources.XAI
    ) {
        if (show_thoughts) {
            state.reasoning +=
                data.choices?.filter((x) => x?.delta?.reasoning_content)?.[0]?.delta?.reasoning_content || '';
        }
        return /** @type {string} */ (data.choices?.[0]?.delta?.content || '');
    } else if (chat_completion_source === chat_completion_sources.OPENROUTER) {
        const imageUrls =
            data?.choices?.[0]?.delta?.images?.filter((x) => x.type === 'image_url')?.map((x) => x?.image_url?.url) ||
            [];
        if (Array.isArray(imageUrls) && imageUrls.length > 0) {
            state.images.push(...imageUrls.filter(isDataURL));
        }
        if (show_thoughts) {
            state.reasoning +=
                data.choices?.filter((x) => x?.delta?.reasoning)?.[0]?.delta?.reasoning ??
                data.choices?.filter((x) => x?.delta?.reasoning_content)?.[0]?.delta?.reasoning_content ??
                data.choices?.filter((x) => x?.message?.reasoning)?.[0]?.message?.reasoning ??
                data.choices?.filter((x) => x?.message?.reasoning_content)?.[0]?.message?.reasoning_content ??
                '';
        }
        // Extract thought signatures from OpenRouter streaming.
        const reasoningDetails = [
            ...(data?.choices?.[0]?.delta?.reasoning_details || []),
            ...(data?.choices?.[0]?.message?.reasoning_details || []),
        ];
        reasoningDetails.forEach((detail) => {
            if (detail.type === 'reasoning.encrypted' && detail.data) {
                const isToolLikeId = typeof detail.id === 'string' && /^(tool_|call_)/.test(detail.id);
                if (typeof detail.id === 'string' && detail.id.length > 0) {
                    state.toolSignatures[detail.id] = detail.data;
                }
                if (!isToolLikeId) {
                    state.signature = detail.data;
                }
            }
        });
    } else if (
        [
            chat_completion_sources.CUSTOM,
            chat_completion_sources.POLLINATIONS,
            chat_completion_sources.AIMLAPI,
            chat_completion_sources.MOONSHOT,
            chat_completion_sources.ELECTRONHUB,
            chat_completion_sources.NANOGPT,
            chat_completion_sources.ZAI,
            chat_completion_sources.SILICONFLOW,
            chat_completion_sources.CHUTES,
            chat_completion_sources.WORKERS_AI,
            chat_completion_sources.FIREWORKS,
        ].includes(chat_completion_source)
    ) {
        if (show_thoughts) {
            state.reasoning +=
                data.choices?.filter((x) => x?.delta?.reasoning_content)?.[0]?.delta?.reasoning_content ??
                data.choices?.filter((x) => x?.delta?.reasoning)?.[0]?.delta?.reasoning ??
                '';
        }
    } else if (chat_completion_source === chat_completion_sources.MISTRALAI && show_thoughts) {
        const choices = /** @type {{delta?: {content?: MistralPart[]}}[] | undefined} */ (data.choices);
        state.reasoning +=
            choices?.filter((x) => x?.delta?.content?.[0]?.thinking)?.[0]?.delta?.content?.[0]?.thinking?.[0]?.text ||
            '';
    }

    const content =
        data.choices?.[0]?.delta?.content ?? data.choices?.[0]?.message?.content ?? data.choices?.[0]?.text ?? '';
    if (chat_completion_source === chat_completion_sources.MISTRALAI && Array.isArray(content)) {
        return joinTextParts(content);
    }
    return /** @type {string} */ (content);
}

/**
 * Converts token probabilities from a chat or text completion.
 * @param {StreamFrame} data
 * @param {import('./chat-completion-models.js').ModelSettings} settings
 * @returns {TokenLogprobs[] | null}
 */
export function parseChatCompletionLogprobs(data, settings) {
    if (!data) {
        return null;
    }

    switch (settings.chat_completion_source) {
        case chat_completion_sources.AIMLAPI: {
            const choices = /** @type {NonNullable<StreamFrame['choices']>} */ (data.choices);
            return Object.keys(choices?.[0]?.logprobs ?? {}).includes('content')
                ? parseOpenAIChatLogprobs(choices[0]?.logprobs)
                : parseOpenAITextLogprobs(choices[0]?.logprobs);
        }
        case chat_completion_sources.OPENAI:
        case chat_completion_sources.AZURE_OPENAI:
        case chat_completion_sources.OPENROUTER:
        case chat_completion_sources.DEEPSEEK:
        case chat_completion_sources.XAI:
        case chat_completion_sources.CUSTOM:
        case chat_completion_sources.CHUTES:
            if (!data.choices?.length) {
                return null;
            }
            // Old text completion models also use the Chat Completion endpoint.
            return textCompletionModels.includes(getChatCompletionModel(settings) ?? '')
                ? parseOpenAITextLogprobs(data.choices[0]?.logprobs)
                : parseOpenAIChatLogprobs(data.choices[0]?.logprobs);
        default:
            return null;
    }
}

/**
 * @param {ProviderLogprobs|undefined} logprobs
 * @returns {TokenLogprobs[] | null}
 */
function parseOpenAIChatLogprobs(logprobs) {
    const { content } = logprobs ?? {};

    if (!Array.isArray(content)) {
        return null;
    }

    /** @type {(x: TokenProbability) => Candidate} */
    const toTuple = (x) => [x.token, x.logprob];

    return content.map(({ token, logprob, top_logprobs = [] }) => {
        // Add the chosen token to top_logprobs if it's not already there, then
        // convert to a list of [token, logprob] pairs
        const chosenTopToken = top_logprobs.some((top) => token === top.token);
        /** @type {Candidate[]} */
        const topLogprobs = chosenTopToken
            ? top_logprobs.map(toTuple)
            : [...top_logprobs.map(toTuple), [token, logprob]];
        return { token, topLogprobs };
    });
}

/**
 * @param {ProviderLogprobs|undefined} logprobs
 * @returns {TokenLogprobs[] | null}
 */
function parseOpenAITextLogprobs(logprobs) {
    const { tokens, token_logprobs, top_logprobs } = /** @type {TextLogprobs} */ (logprobs ?? {});

    if (!Array.isArray(tokens)) {
        return null;
    }

    return tokens.map((token, i) => {
        // Add the chosen token to top_logprobs if it's not already there, then
        // convert to a list of [token, logprob] pairs
        /** @type {Candidate[]} */
        const topLogprobs = top_logprobs[i] ? Object.entries(top_logprobs[i]) : [];
        const chosenTopToken = topLogprobs.some(([topToken]) => token === topToken);
        if (!chosenTopToken) {
            topLogprobs.push([token, token_logprobs[i]]);
        }
        return { token, topLogprobs };
    });
}
