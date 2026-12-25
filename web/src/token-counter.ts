import { estimateTokenCount, sliceByTokens } from 'tokenx';
import { getChatCompletionModel } from '#shared/chat-completion-models.ts';
import { createTokenCounter } from '#shared/tokenizers.ts';
import type { writingSettings } from './solo.ts';

export function tokenCounter(settings: ReturnType<typeof writingSettings>) {
    return createTokenCounter({
        estimateTokenCount,
        sliceByTokens,
        getChatCompletionModel: () => getChatCompletionModel(settings),
        getSettings: () => settings,
    });
}
