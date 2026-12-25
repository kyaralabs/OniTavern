import { isFalseBoolean, isTrueBoolean } from '../strings.js';

/** @import { NamedArguments, SlashCommand } from './SlashCommand.js' */
/** @import { PromptDefinition, PromptOrderEntry } from '../chat-completion-prompts.js' */

/** Keep the parser's arrays intact, including a literal JSON string inside a repeated argument.
 * @param {unknown} value
 * @returns {unknown[]}
 */
function selectors(value) {
    if (Array.isArray(value)) return value;
    if (typeof value === 'string') {
        try {
            const parsed = JSON.parse(value);
            if (Array.isArray(parsed)) return parsed;
        } catch {
            // Plain name or identifier.
        }
    }
    return [value];
}

/** Preserve selector order and match every prompt with the same name. Toggle each ID just once.
 * @param {PromptDefinition[]} prompts
 * @param {NamedArguments} args
 */
function selected(prompts, args) {
    /** @type {Set<string>} */
    const ids = new Set();
    for (const id of selectors(args.identifier)) {
        if (typeof id === 'string' && prompts.some((p) => p.identifier === id)) ids.add(id);
    }
    for (const name of selectors(args.name)) {
        for (const prompt of prompts) if (prompt.name === name) ids.add(prompt.identifier);
    }
    return ids;
}

/**
 * @template {{prompts: PromptDefinition[], order: PromptOrderEntry[]}} T
 * @param {() => T} read
 * @param {(draft: T, ids: Set<string>) => void | Promise<void>} save
 * @returns {SlashCommand[]}
 */
export function createPromptEntryCommands(read, save) {
    const targets = [
        { name: 'identifier', acceptsMultiple: true },
        { name: 'name', acceptsMultiple: true },
    ];
    return [
        {
            name: 'getpromptentry',
            aliases: ['getpromptentries'],
            namedArgumentList: [...targets, { name: 'return' }],
            callback(args) {
                const { prompts, order } = read();
                /** @type {Map<string, boolean>} */
                const states = new Map();
                for (const id of selected(prompts, args)) {
                    const entry = order.find((item) => item.identifier === id);
                    if (entry) states.set(id, entry.enabled);
                }
                let format = args.return ?? 'simple';
                if (format === 'simple' && states.size > 1) format = args.identifier ? 'dict' : 'list';
                if (format === 'dict') return JSON.stringify(Object.fromEntries(states));
                if (format === 'list') return JSON.stringify([...states.values()]);
                return JSON.stringify(states.values().next().value) ?? '';
            },
        },
        {
            name: 'setpromptentry',
            aliases: ['setpromptentries'],
            namedArgumentList: targets,
            async callback(args, value) {
                const draft = read();
                const ids = selected(draft.prompts, args);
                if (!ids.size) return '';
                const state = String(value).trim().toLowerCase();
                for (const id of ids) {
                    const entry = draft.order.find((item) => item.identifier === id);
                    if (!entry) throw new Error('Prompt is missing from the active order: ' + id);
                    if (['toggle', 't', ''].includes(state)) entry.enabled = !entry.enabled;
                    else if (isTrueBoolean(state)) entry.enabled = true;
                    else if (isFalseBoolean(state)) entry.enabled = false;
                }
                await save(draft, ids);
                return '';
            },
        },
    ];
}

/** @typedef {'custom_stopping_strings' | 'user_prompt_bias'} ReplySetting */

/**
 * @param {(key: ReplySetting) => string} read
 * @param {(key: ReplySetting, value: string) => void | Promise<void>} save
 * @returns {SlashCommand[]}
 */
export function createReplySettingCommands(read, save) {
    return [
        {
            name: 'stop-strings',
            aliases: ['stopping-strings', 'custom-stopping-strings', 'custom-stop-strings'],
            namedArgumentList: [{ name: 'force' }],
            async callback(args, value) {
                const text = String(value ?? '').trim();
                if (!text && !isTrueBoolean(String(args.force))) return read('custom_stopping_strings');
                /** @type {unknown} */
                let parsed;
                try {
                    parsed = JSON.parse(text || '[]');
                } catch {
                    // Report malformed text and non-array values the same way.
                }
                if (!Array.isArray(parsed))
                    throw new Error('Invalid list format. The value must be a JSON-serialized array of strings.');
                const result = JSON.stringify(parsed.map(String));
                await save('custom_stopping_strings', result);
                return result;
            },
        },
        {
            name: 'start-reply-with',
            namedArgumentList: [{ name: 'force' }],
            async callback(args, value) {
                if (!value && !isTrueBoolean(String(args.force))) return read('user_prompt_bias');
                const result = String(value ?? '');
                await save('user_prompt_bias', result);
                return result;
            },
        },
    ];
}
