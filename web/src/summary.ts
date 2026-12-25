import { extension_prompt_roles, extension_prompt_types } from '#shared/prompt-constants.ts';
import type { Settings } from '../../shared/contracts/settings.ts';
import type { ChatRows } from './chat.ts';
import { extensionHost } from './extension-host.svelte.ts';
import { fields, string, type Fields } from './fields.ts';

export const defaultPrompt =
    'Ignore previous instructions. Summarize the most important facts and events in the story so far. If a summary already exists in your memory, use that as a base and expand with new facts. Limit the summary to {{words}} words or less. Your response should include nothing but the summary.';

const defaults = {
    memoryFrozen: false,
    SkipWIAN: false,
    prompt: defaultPrompt,
    template: '[Summary: {{summary}}]',
    position: extension_prompt_types.IN_PROMPT,
    role: extension_prompt_roles.SYSTEM,
    scan: false,
    depth: 2,
    promptWords: 200,
    promptMinWords: 25,
    promptMaxWords: 1000,
    promptWordsStep: 25,
    promptInterval: 10,
    promptMinInterval: 0,
    promptMaxInterval: 250,
    promptIntervalStep: 1,
    promptForceWords: 0,
    promptForceWordsStep: 100,
    promptMinForceWords: 0,
    promptMaxForceWords: 10000,
    overrideResponseLength: 0,
    overrideResponseLengthMin: 0,
    overrideResponseLengthMax: 4096,
    overrideResponseLengthStep: 16,
    maxMessagesPerRequest: 0,
    maxMessagesPerRequestMin: 0,
    maxMessagesPerRequestMax: 250,
    maxMessagesPerRequestStep: 1,
    prompt_builder: 0,
};

export type SummarySettings = typeof defaults;
const keys = Object.keys(defaults) as (keyof SummarySettings)[];

export function summaryEnabled(saved: Settings) {
    const disabled = fields(saved.extension_settings).disabledExtensions;
    return extensionHost.enabled && (!Array.isArray(disabled) || !disabled.includes('memory'));
}

export function summarySettings(saved: Settings): SummarySettings {
    const memory = fields(fields(saved.extension_settings).memory);
    return Object.fromEntries(
        keys.map((key) => {
            const fallback = defaults[key];
            let value = memory[key];
            // The original position radio buttons save their numeric values as strings.
            if (typeof fallback === 'number' && typeof value === 'string' && value.trim())
                value = Number.isFinite(Number(value)) ? Number(value) : fallback;
            return [key, typeof value === typeof fallback ? value : fallback];
        }),
    ) as SummarySettings;
}

export function summaryChanges(saved: Settings, original: SummarySettings, draft: SummarySettings) {
    const changes: Fields = {};
    for (const key of keys) {
        if (draft[key] !== original[key]) changes[key] = draft[key];
    }
    if (!Object.keys(changes).length) return;
    const extensions = fields(saved.extension_settings);
    const memory = { ...fields(extensions.memory), ...changes };
    return { ...saved, extension_settings: { ...extensions, memory } };
}

// Keep the newest message available for a swipe. Reading and raw summarization
// both stop one row short, but scheduling counts the whole chat.
const fresh = new WeakSet<object>();

export function latestSummary(rows: ChatRows) {
    // A summary written when there is only a greeting is already live for this turn.
    if (rows.length === 1 && fresh.has(fields(rows[0].extra)))
        return { index: 0, value: string(fields(rows[0].extra).memory) };
    for (let index = rows.length - 2; index >= 0; index--) {
        const value = string(fields(rows[index].extra).memory);
        if (value) return { index, value };
    }
    return { index: -1, value: '' };
}

export function setSummary(rows: ChatRows, index: number, value: string | null) {
    const row = rows[index];
    const extra = { ...fields(row.extra) };
    if (value === null) delete extra.memory;
    else extra.memory = value;
    if (rows.length === 1 && value) fresh.add(extra);
    row.extra = extra;
}

export function countWords(text: string) {
    return text.match(/\b\w+\b/g)?.length ?? 0;
}

export function summaryDue(rows: ChatRows, settings: SummarySettings) {
    const { memoryFrozen, promptInterval, promptForceWords } = settings;
    if (memoryFrozen || !promptInterval || rows.length < promptInterval) return false;
    let wordCount = 0;
    for (let i = rows.length - 1; i >= 0; i--) {
        if (fields(rows[i].extra).memory) break;
        if (rows.length - i >= promptInterval) return true;
        if (promptForceWords) {
            wordCount += countWords(string(rows[i].mes));
            if (wordCount >= promptForceWords) return true;
        }
    }
    return false;
}

export function rawSummary(
    rows: ChatRows,
    settings: SummarySettings,
    prompt: string,
    budget: number,
    count: (text: string) => number,
) {
    const latest = latestSummary(rows);
    const entries: string[] = [];
    let index = latest.index;
    for (let i = latest.index + 1; i < rows.length - 1; i++) {
        const row = rows[i];
        if (row.is_system || !row.mes) continue;
        entries.push(`${row.name}:\n${row.mes}`);
        if (count([prompt, latest.value, ...entries].filter(Boolean).join('\n\n').trim()) > budget) {
            entries.pop();
            break;
        }
        index = i;
        if (settings.maxMessagesPerRequest > 0 && entries.length >= settings.maxMessagesPerRequest) break;
    }
    if (entries.length) return { index, text: [latest.value, ...entries].join('\n\n').trim() };
}
