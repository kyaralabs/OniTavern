import { learnTokenRatio, promptEstimate } from './tokenizers.js';

// A stream can name the model, report input usage and start a tool call in
// different frames. Keep one observation per attempt until it succeeds.
export function trackPromptUsage(request) {
    const { model, chat_completion_source: source } = request;
    const estimate = promptEstimate(request);
    let ambiguous = false;
    let routingConfirmed = source !== 'openrouter';

    return {
        tokens: 0,
        read(data) {
            const usage = data.usage ?? data.message?.usage ?? data.delta?.usage ?? data.x_groq?.usage;
            const google = data.usageMetadata;
            const input =
                usage?.prompt_tokens ?? usage?.input_tokens ?? usage?.tokens?.input_tokens ?? google?.promptTokenCount;
            if (Number.isSafeInteger(input) && input > 0) this.tokens = input;

            // OpenRouter omits no-op stages and strips metadata entirely on
            // cache replays. In streams it can arrive after the usage count.
            const route = data.openrouter_metadata;
            if (source === 'openrouter' && route) {
                routingConfirmed = route.requested === model && route.strategy === 'direct';
                if (!routingConfirmed || route.pipeline?.length) ambiguous = true;
            }

            const reported = data.model ?? data.message?.model ?? data.modelVersion;
            // Direct OpenAI often resolves a named model to its dated snapshot.
            const snapshot =
                source === 'openai' &&
                typeof reported === 'string' &&
                reported.startsWith(model + '-') &&
                /^\d{4}-\d{2}-\d{2}$/.test(reported.slice(model.length + 1));
            if (
                (reported && reported !== model && !snapshot) ||
                usage?.prompt_tokens_details?.cached_tokens ||
                usage?.prompt_tokens_details?.cache_write_tokens ||
                usage?.input_tokens_details?.cached_tokens ||
                usage?.cache_read_input_tokens ||
                usage?.cache_creation_input_tokens ||
                usage?.prompt_cache_hit_tokens ||
                data.x_nanogpt_pricing?.cacheCost ||
                data.x_nanogpt_pricing?.error ||
                google?.cachedContentTokenCount ||
                data.choices?.some((choice) => {
                    const part = choice.delta ?? choice.message;
                    return part?.tool_calls?.length || part?.function_call || part?.images?.length;
                }) ||
                data.content_block?.type === 'tool_use' ||
                data.content?.some?.((part) => part.type === 'tool_use') ||
                data.message?.tool_calls?.length ||
                data.delta?.message?.tool_calls ||
                data.responseContent?.parts?.some((part) => part.functionCall || part.inlineData) ||
                data.candidates?.some((candidate) =>
                    candidate.content?.parts?.some((part) => part.functionCall || part.inlineData),
                )
            )
                ambiguous = true;
        },
        learn() {
            if (!estimate || !this.tokens || ambiguous || !routingConfirmed) return false;
            learnTokenRatio(source, model, this.tokens / estimate);
            return true;
        },
    };
}
