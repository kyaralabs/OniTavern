import { estimateTokenCount, sliceByTokens } from '../lib.js';
import { getChatCompletionModel, oai_settings } from './openai.js';
import { createTokenCounter } from '#shared/tokenizers.js';

export { retryBudget } from '#shared/tokenizers.js';

const counter = createTokenCounter({
    estimateTokenCount,
    sliceByTokens,
    getChatCompletionModel,
    getSettings: () => oai_settings,
});

export const {
    modelFamily,
    tokenFactor,
    getTokenCount,
    requestTokens,
    promptEstimate,
    learnTokenRatio,
    inputBudget,
    trimTokens,
} = counter;

// openai.js binds this callback while the two modules are still initializing.
/** @param {import('#shared/tokenizers.js').TokenMessage} message */
export function messageTokens(message) {
    return counter.messageTokens(message);
}
