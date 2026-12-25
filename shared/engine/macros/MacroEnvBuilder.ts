import { inputs } from './runtime.ts';
import { logMacroGeneralError } from './MacroDiagnostics.ts';
import { getStringHash } from '../strings.ts';

import type { DynamicMacroValue, MacroEnv } from './MacroEnv.types.ts';

export type MacroEnvRawContext = {
    content: string;
    name1Override?: string | null;
    name2Override?: string | null;
    original?: string | null;
    groupOverride?: string | null;
    replaceCharacterCard?: boolean;
    dynamicMacros?: Record<string, DynamicMacroValue> | null;
    postProcessFn?: (value: string) => string;
};

export type MacroEnvProvider = (env: MacroEnv, ctx: MacroEnvRawContext) => void;

/** Registration order for environment providers. */
export const env_provider_order = {
    EARLIEST: 0,
    EARLY: 10,
    NORMAL: 50,
    LATE: 90,
    LATEST: 100,
};

class MacroEnvBuilder {
    #providers: { fn: MacroEnvProvider; order: number }[] = [];

    /**
     * Registers a provider that can augment the MacroEnv with additional
     * data (for extensions, extra context, etc.).
     *
     * Should be called once during initialization.
     */
    registerProvider(provider: MacroEnvProvider, order: number = env_provider_order.NORMAL): void {
        if (typeof provider !== 'function') throw new Error('Provider must be a function');
        this.#providers.push({ fn: provider, order });
    }

    /**
     * Builds a MacroEnv from the raw arguments that are conceptually the
     * same as substituteParams receives, plus a bundle of global helpers.
     */
    buildFromRawEnv(ctx: MacroEnvRawContext): MacroEnv {
        // Create the env first, we will populate it step by step.
        // Some fields are marked as required, so we have to fill them with dummy fields here

        const env: MacroEnv = {
            content: ctx.content,
            contentHash: getStringHash(ctx.content),
            names: { user: '', char: '', group: '', groupNotMuted: '', notChar: '' },
            character: {},
            system: { model: '' },
            functions: { postProcess: (x) => x },
            dynamicMacros: {},
            extra: {},
        };

        if (ctx.replaceCharacterCard) {
            // Use lazy fields - each property is only resolved when accessed
            const fields = inputs.getCharacterCardFieldsLazy();
            if (fields) {
                // Define lazy getters on env.character that delegate to fields
                const fieldMappings = [
                    ['charPrompt', 'system'],
                    ['charInstruction', 'jailbreak'],
                    ['description', 'description'],
                    ['personality', 'personality'],
                    ['scenario', 'scenario'],
                    ['persona', 'persona'],
                    ['mesExamplesRaw', 'mesExamples'],
                    ['version', 'version'],
                    ['charDepthPrompt', 'charDepthPrompt'],
                    ['creatorNotes', 'creatorNotes'],
                    ['firstMessage', 'firstMessage'],
                    ['alternateGreetings', 'alternateGreetings'],
                ] as const;
                for (const [envKey, fieldKey] of fieldMappings) {
                    Object.defineProperty(env.character, envKey, {
                        get() {
                            const value = fields[fieldKey];
                            // alternateGreetings should default to [] instead of ''
                            if (envKey === 'alternateGreetings') {
                                return Array.isArray(value) ? value : [];
                            }
                            return value || '';
                        },
                        enumerable: true,
                        configurable: true,
                    });
                }
            }
        }

        // Names
        env.names.user = ctx.name1Override ?? inputs.name1 ?? '';
        env.names.char = ctx.name2Override ?? inputs.name2 ?? '';
        Object.assign(env.names, getGroupNames(ctx.groupOverride, env.names.char, env.names.user));

        // System
        env.system.model = inputs.getGeneratingModel();

        // Functions
        // original (one-shot) and arbitrary additional values
        if (typeof ctx.original === 'string') {
            let originalSubstituted = false;
            env.functions.original = () => {
                if (originalSubstituted) return '';
                originalSubstituted = true;
                return ctx.original as string;
            };
        }
        env.functions.postProcess = typeof ctx.postProcessFn === 'function' ? ctx.postProcessFn : (x) => x;

        // Dynamic, per-call macros that should be visible only for this evaluation run.
        // Keys are normalized to lowercase for case-insensitive matching.
        if (ctx.dynamicMacros && typeof ctx.dynamicMacros === 'object') {
            for (const [key, value] of Object.entries(ctx.dynamicMacros)) {
                env.dynamicMacros[key.toLowerCase()] = value;
            }
        }

        // Let providers augment the env, if any are registered. Apply them in order,
        // so callers can influence when their provider runs relative to others.
        const orderedProviders = this.#providers.slice().sort((a, b) => a.order - b.order);
        for (const { fn } of orderedProviders) {
            try {
                fn(env, ctx);
            } catch (e) {
                // Provider errors should not break macro evaluation
                logMacroGeneralError({ message: 'MacroEnvBuilder: Provider error', error: e });
            }
        }

        return env;
    }
}

const instance = new MacroEnvBuilder();
export { instance as MacroEnvBuilder };

function getGroupNames(override: string | null | undefined, char: string, user: string) {
    if (typeof override === 'string') {
        return { group: override, groupNotMuted: override, notChar: override };
    }
    const { selectedGroup, groups, characters } = inputs;
    if (!selectedGroup) return { group: char, groupNotMuted: char, notChar: user };

    const group = groups.find((entry) => entry.id === selectedGroup);
    const members = Array.isArray(group?.members)
        ? group.members
              .map((id) => characters.find((c) => c.avatar === id))
              .filter((c) => c !== undefined)
              .filter((c) => c.name)
        : [];
    const names = members.map((c) => c.name);
    const unmuted = members.filter((c) => !group?.disabled_members?.includes(c.avatar));
    return {
        group: names.join(', '),
        groupNotMuted: unmuted.map((c) => c.name).join(', '),
        notChar: [...names.filter((name) => name !== char), user].join(', '),
    };
}
