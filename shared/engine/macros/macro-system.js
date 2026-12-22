// Macro definition groups
import { registerCoreMacros } from './core-macros.js';
import { registerEnvMacros } from './env-macros.js';
import { registerStateMacros } from './state-macros.js';
import { registerChatMacros } from './chat-macros.js';
import { registerTimeMacros } from './time-macros.js';
import { registerVariableMacros } from './variable-macros.js';
import { registerInstructMacros } from './instruct-macros.js';

import { MacroEngine } from './MacroEngine.js';
import { MacroEnvBuilder } from './MacroEnvBuilder.js';
import { inputs } from './runtime.js';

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
 *
 * @param {string} content - The string to substitute parameters in.
 * @param {Object} [options={}] - Options for the substitution.
 * @param {string} [options.name1Override] - The name of the user. Uses global name1 if not provided.
 * @param {string} [options.name2Override] - The name of the character. Uses global name2 if not provided.
 * @param {string} [options.original] - The original message for {{original}} substitution.
 * @param {string} [options.groupOverride] - The group members list for {{group}} substitution.
 * @param {boolean} [options.replaceCharacterCard=true] - Whether to replace character card macros.
 * @param {Record<string, import('./MacroEnv.types.js').DynamicMacroValue>} [options.dynamicMacros={}] - Additional environment variables as dynamic macros for substitution. Registered as macro functions.
 * @param {(x: string) => string} [options.postProcessFn=(x) => x] - Post-processing function for each substituted macro.
 * @returns {string} The string with substituted parameters.
 */
export function substituteParams(content, options = {}) {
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
