import { modelMaximum } from '#shared/model-limits.js';
import type { ChatRows } from './chat.ts';
import { string } from './fields.ts';
import type { completionSettings } from './solo.ts';
import { countWords, type SummarySettings } from './summary.ts';
import { tokenCounter } from './token-counter.ts';

export function summaryBudget({ settings, models }: ReturnType<typeof completionSettings>, draft: SummarySettings) {
    const counter = tokenCounter(settings);
    const budget = counter.inputBudget(
        settings.openai_max_context,
        draft.overrideResponseLength || settings.openai_max_tokens,
        modelMaximum(settings, models),
    );
    return { counter, budget };
}

export function summarySuggestions(
    rows: ChatRows,
    context: ReturnType<typeof completionSettings>,
    draft: SummarySettings,
) {
    const texts = rows.filter((row) => !row.is_system && row.mes).map((row) => string(row.mes));
    const wordCount = texts.reduce((total, text) => total + countWords(text), 0);
    if (!wordCount) return;
    const { counter, budget } = summaryBudget(context, draft);
    const tokens = counter.getTokenCount(texts.join('\n'));
    const tokensPerWord = tokens / wordCount;
    const averageWords = wordCount / texts.length;
    const allowance = budget - counter.getTokenCount(draft.prompt) - Math.round(draft.promptWords * tokensPerWord);
    const capacity = Math.floor(allowance / (tokens / texts.length));
    const target = draft.maxMessagesPerRequest || Math.max(0, capacity);
    const interval = target + (capacity - target) / 4;

    const wordBudget = Math.round(budget / tokensPerWord) - draft.promptWords - countWords(draft.prompt);
    const messages = draft.maxMessagesPerRequest || Math.max(0, Math.floor(wordBudget / averageWords));
    const forceWords = messages * averageWords + wordBudget / 4;
    const fit = (value: number, min: number, max: number, step: number) =>
        Math.min(max, Math.max(min, Math.round(value / step) * step));
    return {
        promptInterval: fit(
            Math.max(1, Math.floor(interval / 5) * 5),
            draft.promptMinInterval,
            draft.promptMaxInterval,
            draft.promptIntervalStep,
        ),
        promptForceWords: fit(
            Math.max(1, Math.floor(forceWords / 100) * 100),
            draft.promptMinForceWords,
            draft.promptMaxForceWords,
            draft.promptForceWordsStep,
        ),
    };
}
