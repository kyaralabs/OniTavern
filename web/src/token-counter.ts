import { estimateTokenCount, sliceByTokens } from 'tokenx';
import { getChatCompletionModel } from '#shared/chat-completion-models.js';
import { createTokenCounter } from '#shared/tokenizers.js';
import type { writingSettings } from './solo.ts';

export function tokenCounter(settings: ReturnType<typeof writingSettings>) {
    return createTokenCounter({
        estimateTokenCount,
        sliceByTokens,
        getChatCompletionModel: () => getChatCompletionModel(settings),
        getSettings: () => settings,
    });
}
