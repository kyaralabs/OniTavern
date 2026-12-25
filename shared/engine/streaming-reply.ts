import { chat_completion_sources } from './prompt-constants.ts';
import { getChatCompletionModel } from './chat-completion-models.ts';
import { textCompletionModels } from './generation-parameters.ts';

export type StreamState = {
    reasoning: string;
    images: string[];
    signature: string;
    toolSignatures: Record<string, string>;
};
/** A token and its log probability. */
export type Candidate = [string, number];
export type TokenLogprobs = { token: string; topLogprobs: Candidate[] };
export type MistralPart = { text?: string; thinking?: { text: string }[] };
export type GooglePart = {
    text?: string;
    thought?: boolean;
    thoughtSignature?: string;
    inlineData?: { mimeType: string; data: string };
};
export type TokenProbability = { token: string; logprob: number };
export type TextLogprobs = { tokens: string[]; token_logprobs: number[]; top_logprobs: Record<string, number>[] };
export type ProviderLogprobs = {
    content?: (TokenProbability & { top_logprobs?: TokenProbability[] })[];
} & Partial<TextLogprobs>;

export type ChoiceDelta = {
    content?: string | MistralPart[];
    reasoning?: string;
    reasoning_content?: string;
    tool_calls?: import('./tool-call-deltas.ts').ToolCall[];
    function_call?: unknown;
    reasoning_details?: { type: string; id?: string; data?: string }[];
    images?: { type: string; image_url: { url: string } }[];
};

export type StreamFrame = {
    choices?: {
        index?: number;
        text?: string;
        delta?: ChoiceDelta;
        message?: ChoiceDelta;
        logprobs?: ProviderLogprobs;
    }[];
    delta?: { text?: string; thinking?: string; message?: { content?: { text?: string }; tool_plan?: string } };
    candidates?: { content?: { parts?: GooglePart[] } }[];
};

export function joinTextParts(parts: MistralPart[]) {
    return parts
        .map((part) => part.text)
        .filter(Boolean)
        .join('');
}

/** Extracts text and updates the accumulated reasoning, images and signatures. */
export function getStreamingReply(
    data: StreamFrame,
    state: StreamState,
    chat_completion_source: string,
    show_thoughts: boolean,
    isDataURL: (url: string) => boolean,
): string {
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
        return (data.choices?.[0]?.delta?.content || '') as string;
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
        const choices = data.choices as { delta?: { content?: MistralPart[] } }[] | undefined;
        state.reasoning +=
            choices?.filter((x) => x?.delta?.content?.[0]?.thinking)?.[0]?.delta?.content?.[0]?.thinking?.[0]?.text ||
            '';
    }

    const content =
        data.choices?.[0]?.delta?.content ?? data.choices?.[0]?.message?.content ?? data.choices?.[0]?.text ?? '';
    if (chat_completion_source === chat_completion_sources.MISTRALAI && Array.isArray(content)) {
        return joinTextParts(content);
    }
    return content as string;
}

/** Converts token probabilities from a chat or text completion. */
export function parseChatCompletionLogprobs(
    data: StreamFrame,
    settings: import('./chat-completion-models.ts').ModelSettings,
): TokenLogprobs[] | null {
    if (!data) {
        return null;
    }

    switch (settings.chat_completion_source) {
        case chat_completion_sources.AIMLAPI: {
            const choices = data.choices as NonNullable<StreamFrame['choices']>;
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

function parseOpenAIChatLogprobs(logprobs: ProviderLogprobs | undefined): TokenLogprobs[] | null {
    const { content } = logprobs ?? {};

    if (!Array.isArray(content)) {
        return null;
    }

    const toTuple: (x: TokenProbability) => Candidate = (x) => [x.token, x.logprob];

    return content.map(({ token, logprob, top_logprobs = [] }) => {
        // Add the chosen token to top_logprobs if it's not already there, then
        // convert to a list of [token, logprob] pairs
        const chosenTopToken = top_logprobs.some((top) => token === top.token);

        const topLogprobs: Candidate[] = chosenTopToken
            ? top_logprobs.map(toTuple)
            : [...top_logprobs.map(toTuple), [token, logprob]];
        return { token, topLogprobs };
    });
}

function parseOpenAITextLogprobs(logprobs: ProviderLogprobs | undefined): TokenLogprobs[] | null {
    const { tokens, token_logprobs, top_logprobs } = (logprobs ?? {}) as TextLogprobs;

    if (!Array.isArray(tokens)) {
        return null;
    }

    return tokens.map((token, i) => {
        // Add the chosen token to top_logprobs if it's not already there, then
        // convert to a list of [token, logprob] pairs

        const topLogprobs: Candidate[] = top_logprobs[i] ? Object.entries(top_logprobs[i]) : [];
        const chosenTopToken = topLogprobs.some(([topToken]) => token === topToken);
        if (!chosenTopToken) {
            topLogprobs.push([token, token_logprobs[i]]);
        }
        return { token, topLogprobs };
    });
}
