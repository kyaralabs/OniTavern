// Macro definition groups
import { registerCoreMacros } from './core-macros.ts';
import { registerEnvMacros } from './env-macros.ts';
import { registerStateMacros } from './state-macros.ts';
import { registerChatMacros } from './chat-macros.ts';
import { registerTimeMacros } from './time-macros.ts';
import { registerVariableMacros } from './variable-macros.ts';
import { registerInstructMacros } from './instruct-macros.ts';
import type { DynamicMacroValue } from './MacroEnv.types.ts';

import { MacroEngine } from './MacroEngine.ts';
import { MacroEnvBuilder } from './MacroEnvBuilder.ts';
import { inputs } from './runtime.ts';

/**
 * Registers all built-in macros in a well-defined order.
 * Intended to be called once during app initialization.
 */
export function initRegisterMacros() {
    // Core utilities and generic helpers
    registerCoreMacros();

    // Env / character / system / extras
    registerEnvMacros();

    // Runtime state tracking (eventSource etc.)
    registerStateMacros();

    // Chat/history inspection macros
    registerChatMacros();

    // Time / date / durations
    registerTimeMacros();

    // Variable and instruct macros
    registerVariableMacros(inputs.variables);
    registerInstructMacros();
}

/**
 * Substitutes {{macros}} in a string.
 *
 * This will replace all registered macros and dynamic additional macros as environment context.
 * @param content The string to substitute parameters in.
 * @param options Options for the substitution.
 * @returns The string with substituted parameters.
 */
export function substituteParams(
    content: string,
    options: {
        /** The name of the user. Uses global name1 if not provided. */
        name1Override?: string;
        /** The name of the character. Uses global name2 if not provided. */
        name2Override?: string;
        /** The original message for {{original}} substitution. */
        original?: string;
        /** The group members list for {{group}} substitution. */
        groupOverride?: string;
        /** Whether to replace character card macros. */
        replaceCharacterCard?: boolean;
        /** Additional environment variables as dynamic macros for substitution. Registered as macro functions. */
        dynamicMacros?: Record<string, DynamicMacroValue>;
        /** Post-processing function for each substituted macro. */
        postProcessFn?: (x: string) => string;
    } = {},
): string {
    if (!content) return '';

    if (typeof content !== 'string') {
        console.warn('substituteParams: content will be coerced to string', content);
        content = String(content);
    }

    const env = MacroEnvBuilder.buildFromRawEnv({
        ...options,
        content,
        replaceCharacterCard: options.replaceCharacterCard ?? true,
    });
    return MacroEngine.evaluate(content, env);
}
