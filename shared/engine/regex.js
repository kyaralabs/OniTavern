import { substituteParams } from './macros/macro-system.js';
import { regexFromString } from './strings.js';

/**
 * @typedef {object} RegexScript
 * @property {string} id - UUID of the script
 * @property {string} scriptName - The name of the script
 * @property {string} findRegex - The regex to find
 * @property {string} replaceString - The string to replace
 * @property {string[]} trimStrings - The strings to trim
 * @property {number[]} placement - The placement of the script
 * @property {boolean} disabled - Whether the script is disabled
 * @property {boolean} markdownOnly - Whether the script only applies to Markdown
 * @property {boolean} promptOnly - Whether the script only applies to prompts
 * @property {boolean} runOnEdit - Whether the script runs on edit
 * @property {number} substituteRegex - Whether the regex should be substituted
 * @property {number|null} minDepth - The minimum depth
 * @property {number|null} maxDepth - The maximum depth
 *
 * @typedef {{characterOverride?: string}} RegexScriptParams
 * @typedef {RegexScriptParams & {isMarkdown?: boolean, isPrompt?: boolean, isEdit?: boolean, depth?: number}} RegexParams
 * @typedef {{index: number, match: string, replacement: string, captures: string[]}} RegexMatch
 * @typedef {{matches: RegexMatch[], invalid?: boolean}} RegexTrace
 */

/**
 * @readonly
 * @enum {number} Regex script types
 */
export const SCRIPT_TYPES = {
    // ORDER MATTERS: defines the regex script priority
    GLOBAL: 0,
    PRESET: 2,
    SCOPED: 1,
};

/**
 * Special type for unknown/invalid script types.
 */
export const SCRIPT_TYPE_UNKNOWN = -1;

/**
 * @readonly
 * @enum {number} Where the regex script should be applied
 */
export const regex_placement = {
    /**
     * @deprecated MD Display is deprecated. Do not use.
     */
    MD_DISPLAY: 0,
    USER_INPUT: 1,
    AI_OUTPUT: 2,
    SLASH_COMMAND: 3,
    // 4 - sendAs (legacy)
    WORLD_INFO: 5,
    REASONING: 6,
};

/**
 * @readonly
 * @enum {number} How to substitute parameters in the find regex
 */
export const substitute_find_regex = {
    NONE: 0,
    RAW: 1,
    ESCAPED: 2,
};

/** @param {string} x */
function sanitizeRegexMacro(x) {
    return x && typeof x === 'string'
        ? x.replaceAll(/[\n\r\t\v\f\0.^$*+?{}[\]\\/|()]/gs, function (s) {
              switch (s) {
                  case '\n':
                      return '\\n';
                  case '\r':
                      return '\\r';
                  case '\t':
                      return '\\t';
                  case '\v':
                      return '\\v';
                  case '\f':
                      return '\\f';
                  case '\0':
                      return '\\0';
                  default:
                      return '\\' + s;
              }
          })
        : x;
}

/**
 * Manages the compiled regex cache with LRU eviction.
 */
class RegexProvider {
    /** @type {Map<string, RegExp>} */
    #cache = new Map();
    #maxSize = 1000;

    /**
     * Gets a regex instance by its string representation.
     * @param {string} regexString The regex string to retrieve
     * @returns {RegExp?} Compiled regex or null if invalid
     */
    get(regexString) {
        const regex = this.#cache.get(regexString) ?? regexFromString(regexString);
        if (!regex) return null;

        // Reinsert a cache hit as the most recently used entry.
        this.#cache.delete(regexString);
        if (this.#cache.size >= this.#maxSize) {
            const oldest = this.#cache.keys().next();
            if (!oldest.done) this.#cache.delete(oldest.value);
        }
        this.#cache.set(regexString, regex);

        // Reset lastIndex for global/sticky regexes
        if (regex.global || regex.sticky) {
            regex.lastIndex = 0;
        }

        return regex;
    }

    /**
     * Clears the entire cache.
     */
    clear() {
        this.#cache.clear();
    }
}

export const regexProvider = new RegexProvider();

/**
 * Hidden messages have a display depth but do not count toward anyone else's.
 * @param {{is_system?: boolean}[]} chat
 * @param {number} messageId
 */
export function getRegexDisplayDepth(chat, messageId) {
    return messageId >= 0 && messageId < chat.length
        ? chat.slice(Number(messageId) + 1).filter((message) => !message.is_system).length
        : undefined;
}

/**
 * Read the active settings, card and preset on every call. The editor needs the
 * original arrays even for scripts that have not been allowed to run.
 * @param {object} inputs
 * @param {() => boolean} inputs.isDisabled
 * @param {() => RegexScript[]} inputs.getGlobalScripts
 * @param {() => unknown} inputs.getScopedScripts
 * @param {() => unknown} inputs.getPresetScripts
 * @param {() => boolean} inputs.isScopedAllowed
 * @param {() => boolean} inputs.isPresetAllowed
 */
export function createRegexEngine(inputs) {
    /**
     * @param {{allowedOnly?: boolean}} [options]
     */
    function getRegexScripts(options) {
        return Object.values(SCRIPT_TYPES).flatMap((type) => getScriptsByType(type, options));
    }

    /**
     * @param {SCRIPT_TYPES | typeof SCRIPT_TYPE_UNKNOWN} scriptType
     * @param {{allowedOnly?: boolean}} [options]
     * @returns {RegexScript[]}
     */
    function getScriptsByType(scriptType, { allowedOnly } = {}) {
        switch (scriptType) {
            case SCRIPT_TYPE_UNKNOWN:
                return [];
            case SCRIPT_TYPES.GLOBAL:
                return inputs.getGlobalScripts() ?? [];
            case SCRIPT_TYPES.SCOPED: {
                if (allowedOnly && !inputs.isScopedAllowed()) return [];
                const scripts = inputs.getScopedScripts();
                return Array.isArray(scripts) ? scripts : [];
            }
            case SCRIPT_TYPES.PRESET: {
                if (allowedOnly && !inputs.isPresetAllowed()) return [];
                const scripts = inputs.getPresetScripts();
                return Array.isArray(scripts) ? scripts : [];
            }
            default:
                console.warn(`getScriptsByType: Invalid script type ${scriptType}`);
                return [];
        }
    }

    /**
     * Apply the allowed scripts in global, preset and character order.
     * @param {string | undefined} rawString
     * @param {regex_placement} placement
     * @param {RegexParams} [params]
     */
    function getRegexedString(rawString, placement, { characterOverride, isMarkdown, isPrompt, isEdit, depth } = {}) {
        if (typeof rawString !== 'string') {
            console.warn('getRegexedString: rawString is not a string. Returning empty string.');
            return '';
        }

        if (inputs.isDisabled() || !rawString || placement === undefined) {
            return rawString;
        }

        let finalString = rawString;
        for (const script of getRegexScripts({ allowedOnly: true })) {
            // Plain scripts already ran on the source message before rendering or building the prompt.
            const applies =
                (script.markdownOnly && isMarkdown) ||
                (script.promptOnly && isPrompt) ||
                (!script.markdownOnly && !script.promptOnly && !isMarkdown && !isPrompt);
            if (!applies) continue;

            if (isEdit && !script.runOnEdit) {
                console.debug(`getRegexedString: Skipping script ${script.scriptName} because it does not run on edit`);
                continue;
            }

            // Check if the depth is within the min/max depth
            if (typeof depth === 'number') {
                if (script.minDepth !== null && script.minDepth >= -1 && depth < script.minDepth) {
                    console.debug(
                        `getRegexedString: Skipping script ${script.scriptName} because depth ${depth} is less than minDepth ${script.minDepth}`,
                    );
                    continue;
                }

                if (script.maxDepth !== null && script.maxDepth >= 0 && depth > script.maxDepth) {
                    console.debug(
                        `getRegexedString: Skipping script ${script.scriptName} because depth ${depth} is greater than maxDepth ${script.maxDepth}`,
                    );
                    continue;
                }
            }

            if (script.placement.includes(placement)) {
                finalString = runRegexScript(script, finalString, { characterOverride });
            }
        }

        return finalString;
    }

    return { getRegexScripts, getScriptsByType, getRegexedString };
}

/**
 * Runs the provided regex script on the given string
 * @param {RegexScript} regexScript The regex script to run
 * @param {string} rawString The string to run the regex script on
 * @param {RegexScriptParams & {trace?: RegexTrace}} params The debugger can collect matches during the actual replacement.
 * @returns {string} The new string
 */
export function runRegexScript(regexScript, rawString, { characterOverride, trace } = {}) {
    if (!regexScript || regexScript.disabled || !regexScript.findRegex || !rawString) {
        return rawString;
    }

    const getRegexString = () => {
        switch (Number(regexScript.substituteRegex)) {
            case substitute_find_regex.NONE:
                return regexScript.findRegex;
            case substitute_find_regex.RAW:
                return substituteParams(regexScript.findRegex);
            case substitute_find_regex.ESCAPED:
                return substituteParams(regexScript.findRegex, { postProcessFn: sanitizeRegexMacro });
            default:
                console.warn(
                    `runRegexScript: Unknown substituteRegex value ${regexScript.substituteRegex}. Using raw regex.`,
                );
                return regexScript.findRegex;
        }
    };
    const findRegex = regexProvider.get(getRegexString());

    if (!findRegex) {
        if (trace) trace.invalid = true;
        return rawString;
    }

    return rawString.replace(findRegex, (...args) => {
        // A repeated reference only preserves the original capture once.
        const captures = trace ? new Map() : undefined;
        const replaceString = regexScript.replaceString.replace(/{{match}}/gi, '$0');
        const replaceWithGroups = replaceString.replaceAll(/\$(\d+)|\$<([^>]+)>/g, (reference, num, groupName) => {
            let match;
            if (num) {
                // Handle numbered capture groups ($1, $2, etc.)
                match = args[Number(num)];
            } else if (groupName) {
                // Handle named capture groups ($<name>)
                const groups = args[args.length - 1];
                match = groups && typeof groups === 'object' && groups[groupName];
            }

            // No match found - return the empty string
            if (!match) {
                return '';
            }

            // Remove trim strings from the match
            const filtered = filterString(match, regexScript.trimStrings, { characterOverride });
            captures?.set(reference, filtered);
            return filtered;
        });

        // Substitute at the end
        const replacement = substituteParams(replaceWithGroups);
        if (trace && captures) {
            // Named groups append one more argument after the offset and source.
            const index = args.at(typeof args.at(-1) === 'object' ? -3 : -2);
            trace.matches.push({ index, match: args[0], replacement, captures: [...captures.values()] });
        }
        return replacement;
    });
}

/**
 * @param {string} rawString
 * @param {string[]} trimStrings
 * @param {RegexScriptParams} params
 */
function filterString(rawString, trimStrings, { characterOverride } = {}) {
    // /regex exposes these errors. Keep the names stable after minification
    // for malformed imports and out-of-range captures that select the match offset.
    if (typeof trimStrings.forEach !== 'function') {
        throw new TypeError('trimStrings.forEach is not a function');
    }
    let finalString = rawString;
    trimStrings.forEach((trimString) => {
        const subTrimString = substituteParams(trimString, { name2Override: characterOverride });
        if (typeof finalString.replaceAll !== 'function') {
            throw new TypeError('finalString.replaceAll is not a function');
        }
        finalString = finalString.replaceAll(subTrimString, '');
    });

    return finalString;
}
