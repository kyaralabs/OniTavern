import { matchesCharacterFilter } from './world-info-character-filter.js';
import { escapeRegex } from './strings.js';
import { buildWorldInfoPrompt, byWorldInfoOrder } from './world-info-prompt.js';
import { WorldInfoTimedEffects } from './world-info-timed-effects.js';

/** @typedef {import('./world-info-entries.js').ScanEntry} WIScanEntry */

export const world_info_logic = {
    AND_ANY: 0,
    NOT_ALL: 1,
    NOT_ANY: 2,
    AND_ALL: 3,
};

/**
 * @enum {number} Possible states of the WI evaluation
 */
export const scan_state = {
    /**
     * The scan will be stopped.
     */
    NONE: 0,
    /**
     * Initial state.
     */
    INITIAL: 1,
    /**
     * The scan is triggered by a recursion step.
     */
    RECURSION: 2,
    /**
     * The scan is triggered by a min activations depth skew.
     */
    MIN_ACTIVATIONS: 3,
};

export const DEFAULT_WEIGHT = 100;
export const MAX_SCAN_DEPTH = 1000;

/**
 * @typedef {object} WIGlobalScanData The chat-independent data to be scanned. Each of
 *     these fields can be enabled for scanning per entry.
 * @property {string} personaDescription User persona description
 * @property {string} characterDescription Character description
 * @property {string} characterPersonality Character personality
 * @property {string} characterDepthPrompt Character depth prompt (sometimes referred to as character notes)
 * @property {string} scenario Character defined scenario
 * @property {string} creatorNotes Character creator notes
 * @property {string} trigger The type that triggered the scan, e.g. 'normal', 'continue', etc.
 */

/** @type {Readonly<WIGlobalScanData>} */
const defaultGlobalScanData = Object.freeze({
    trigger: 'normal',
    personaDescription: '',
    characterDescription: '',
    characterPersonality: '',
    characterDepthPrompt: '',
    scenario: '',
    creatorNotes: '',
});

/**
 * Gets a real regex object from a slash-delimited regex string
 *
 * This function works with `/` as delimiter, and each occurance of it inside the regex has to be escaped.
 * Flags are optional, but can only be valid flags supported by JavaScript's `RegExp` (`g`, `i`, `m`, `s`, `u`, `y`).
 *
 * @param {string} input - A delimited regex string
 * @returns {RegExp|null} The regex object, or null if not a valid regex
 */
export function parseRegexFromString(input) {
    // Extracting the regex pattern and flags
    let match = input.match(/^\/([\w\W]+?)\/([gimsuy]*)$/);
    if (!match) {
        return null; // Not a valid regex format
    }

    let [, pattern, flags] = match;

    // If we find any unescaped slash delimiter, we also exit out.
    // JS doesn't care about delimiters inside regex patterns, but for this to be a valid regex outside of our implementation,
    // we have to make sure that our delimiter is correctly escaped. Or every other engine would fail.
    if (pattern.match(/(^|[^\\])\//)) {
        return null;
    }

    // Now we need to actually unescape the slash delimiters, because JS doesn't care about delimiters
    pattern = pattern.replace('\\/', '/');

    // Then we return the regex. If it fails, it was invalid syntax.
    try {
        return new RegExp(pattern, flags);
    } catch (e) {
        return null;
    }
}

/**
 * Represents a scanning buffer for one evaluation of World Info.
 */
class WorldInfoBuffer {
    #settings;

    /**
     * @type {WIGlobalScanData} Chat independent data to be scanned, such as persona and character descriptions
     */
    #globalScanData;

    /**
     * @type {string[]} Array of messages sorted by ascending depth
     */
    #depthBuffer = [];

    /**
     * @type {string[]} Array of strings added by recursive scanning
     */
    #recurseBuffer = [];

    /**
     * @type {string[]} Array of strings added by prompt injections that are valid for the current scan
     */
    #injectBuffer = [];

    /**
     * @type {number} The skew of the global scan depth. Used in "min activations"
     */
    #skew = 0;

    /**
     * @type {number} The starting depth of the global scan depth.
     */
    #startDepth = 0;

    /**
     * Initialize the buffer with the given messages.
     * @param {string[]} messages Array of messages to add to the buffer
     * @param {WIGlobalScanData} globalScanData Chat independent context to be scanned
     * @param {{depth: number, caseSensitive?: boolean, wholeWords?: boolean}} settings Live scan settings
     */
    constructor(messages, globalScanData, settings) {
        this.#settings = settings;
        this.#initDepthBuffer(messages);
        this.#globalScanData = globalScanData;
    }

    /**
     * Populates the buffer with the given messages.
     * @param {string[]} messages Array of messages to add to the buffer
     * @returns {void} Hardly seen nothing down here
     */
    #initDepthBuffer(messages) {
        for (let depth = 0; depth < MAX_SCAN_DEPTH; depth++) {
            if (messages[depth]) {
                this.#depthBuffer[depth] = messages[depth].trim();
            }
            // break if last message is reached
            if (depth === messages.length - 1) {
                break;
            }
        }
    }

    /**
     * Gets a string that respects the case sensitivity setting
     * @param {string} str The string to transform
     * @param {WIScanEntry} entry The entry that triggered the scan
     * @returns {string} The transformed string
     */
    #transformString(str, entry) {
        const caseSensitive = entry.caseSensitive ?? this.#settings.caseSensitive;
        return caseSensitive ? str : str.toLowerCase();
    }

    /**
     * Gets all messages up to the given depth + recursion buffer.
     * @param {WIScanEntry} entry The entry that triggered the scan
     * @param {number} scanState The state of the scan
     * @returns {string} A slice of buffer until the given depth (inclusive)
     */
    get(entry, scanState) {
        let depth = entry.scanDepth ?? this.getDepth();
        if (depth <= this.#startDepth) {
            return '';
        }

        if (depth < 0) {
            console.error(`[WI] Invalid WI scan depth ${depth}. Must be >= 0`);
            return '';
        }

        if (depth > MAX_SCAN_DEPTH) {
            console.warn(`[WI] Invalid WI scan depth ${depth}. Truncating to ${MAX_SCAN_DEPTH}`);
            depth = MAX_SCAN_DEPTH;
        }

        const MATCHER = '\x01';
        const JOINER = '\n' + MATCHER;
        let result = MATCHER + this.#depthBuffer.slice(this.#startDepth, depth).join(JOINER);

        if (entry.matchPersonaDescription && this.#globalScanData.personaDescription) {
            result += JOINER + this.#globalScanData.personaDescription;
        }
        if (entry.matchCharacterDescription && this.#globalScanData.characterDescription) {
            result += JOINER + this.#globalScanData.characterDescription;
        }
        if (entry.matchCharacterPersonality && this.#globalScanData.characterPersonality) {
            result += JOINER + this.#globalScanData.characterPersonality;
        }
        if (entry.matchCharacterDepthPrompt && this.#globalScanData.characterDepthPrompt) {
            result += JOINER + this.#globalScanData.characterDepthPrompt;
        }
        if (entry.matchScenario && this.#globalScanData.scenario) {
            result += JOINER + this.#globalScanData.scenario;
        }
        if (entry.matchCreatorNotes && this.#globalScanData.creatorNotes) {
            result += JOINER + this.#globalScanData.creatorNotes;
        }

        if (this.#injectBuffer.length > 0) {
            result += JOINER + this.#injectBuffer.join(JOINER);
        }

        // Min activations should not include the recursion buffer
        if (this.#recurseBuffer.length > 0 && scanState !== scan_state.MIN_ACTIVATIONS) {
            result += JOINER + this.#recurseBuffer.join(JOINER);
        }

        return result;
    }

    /**
     * Matches the given string against the buffer.
     * @param {string} haystack The string to search in
     * @param {string} needle The string to search for
     * @param {WIScanEntry} entry The entry that triggered the scan
     * @returns {boolean} True if the string was found in the buffer
     */
    matchKeys(haystack, needle, entry) {
        // If the needle is a regex, we do regex pattern matching and override all the other options
        const keyRegex = parseRegexFromString(needle);
        if (keyRegex) {
            return keyRegex.test(haystack);
        }

        // Otherwise we do normal matching of plaintext with the chosen entry settings
        haystack = this.#transformString(haystack, entry);
        const transformedString = this.#transformString(needle, entry);
        const matchWholeWords = entry.matchWholeWords ?? this.#settings.wholeWords;

        if (matchWholeWords) {
            const keyWords = transformedString.split(/\s+/);

            if (keyWords.length > 1) {
                return haystack.includes(transformedString);
            } else {
                // Use custom boundaries to include punctuation and other non-alphanumeric characters
                const regex = new RegExp(`(?:^|\\W)(${escapeRegex(transformedString)})(?:$|\\W)`);
                if (regex.test(haystack)) {
                    return true;
                }
            }
        } else {
            return haystack.includes(transformedString);
        }

        return false;
    }

    /**
     * Adds a message to the recursion buffer.
     * @param {string} message The message to add
     */
    addRecurse(message) {
        this.#recurseBuffer.push(message);
    }

    /**
     * Adds an injection to the buffer.
     * @param {string} message The injection to add
     */
    addInject(message) {
        this.#injectBuffer.push(message);
    }

    /**
     * Checks if the recursion buffer is not empty.
     * @returns {boolean} Returns true if the recursion buffer is not empty, otherwise false
     */
    hasRecurse() {
        return this.#recurseBuffer.length > 0;
    }

    /**
     * Increments skew to advance the scan range.
     */
    advanceScan() {
        this.#skew++;
    }

    /**
     * @returns {number} Settings' depth + current skew.
     */
    getDepth() {
        return this.#settings.depth + this.#skew;
    }

    /**
     * Gets the match score for the given entry.
     * @param {WIScanEntry} entry Entry to check
     * @param {number} scanState The state of the scan
     * @returns {number} The number of key activations for the given entry
     */
    getScore(entry, scanState) {
        const bufferState = this.get(entry, scanState);
        let numberOfPrimaryKeys = 0;
        let numberOfSecondaryKeys = 0;
        let primaryScore = 0;
        let secondaryScore = 0;

        // Increment score for every key found in the buffer
        if (Array.isArray(entry.key)) {
            numberOfPrimaryKeys = entry.key.length;
            for (const key of entry.key) {
                if (this.matchKeys(bufferState, key, entry)) {
                    primaryScore++;
                }
            }
        }

        // Increment score for every secondary key found in the buffer
        if (Array.isArray(entry.keysecondary)) {
            numberOfSecondaryKeys = entry.keysecondary.length;
            for (const key of entry.keysecondary) {
                if (this.matchKeys(bufferState, key, entry)) {
                    secondaryScore++;
                }
            }
        }

        // No keys == no score
        if (!numberOfPrimaryKeys) {
            return 0;
        }

        // Only positive logic influences the score
        if (numberOfSecondaryKeys > 0) {
            switch (entry.selectiveLogic) {
                // AND_ANY: Add both scores
                case world_info_logic.AND_ANY:
                    return primaryScore + secondaryScore;
                // AND_ALL: Add both scores if all secondary keys are found, otherwise only primary score
                case world_info_logic.AND_ALL:
                    return secondaryScore === numberOfSecondaryKeys ? primaryScore + secondaryScore : primaryScore;
            }
        }

        return primaryScore;
    }
}

/**
 * Older books use true for level one. Preserve other saved values as-is,
 * since two levels stored as strings compare as strings.
 * @param {WIScanEntry} entry
 */
function recursionLevel(entry) {
    const level = entry.delayUntilRecursion;
    return level === true ? 1 : level || 0;
}

/**
 * @typedef {object} ScanSettings
 * @property {number} depth
 * @property {number} minActivations
 * @property {number} minActivationsDepthMax
 * @property {number} budget
 * @property {number} budgetCap
 * @property {number} [maxRecursionSteps]
 * @property {boolean} [recursive]
 * @property {boolean} [overflowAlert]
 * @property {boolean} [caseSensitive]
 * @property {boolean} [wholeWords]
 * @property {boolean} [groupScoring]
 *
 * @typedef {object} ScanContext
 * @property {Record<string, {scan?: boolean}>} extensionPrompts
 * @property {number} systemRole
 * @property {string | null} [character]
 * @property {string[]} [tags]
 * @property {string} [persona]
 * @property {(prompt: ReturnType<typeof buildWorldInfoPrompt>) => void} updateAuthorsNote
 *
 * @typedef {object} ScanPass
 * @property {{current: number, next: number, loopCount: number}} state
 * @property {{all: WIScanEntry[], successful: WIScanEntry[]}} new
 * @property {{entries: Map<string, WIScanEntry>, text: string}} activated
 * @property {WIScanEntry[]} sortedEntries
 * @property {{availableLevels: (number | string)[], currentLevel: number | string | undefined}} recursionDelay
 * @property {{current: number, overflowed: boolean}} budget
 * @property {WorldInfoTimedEffects} timedEffects
 */

/**
 * Scan newest-first messages. Chat length is the clock for sticky, cooldown and delay.
 * Keep timed effects with the chat that started the scan, even if the user switches chats during an await.
 * Keep listeners inline: they can edit the pending scan, including its next state and budget.
 * @param {object} inputs
 * @param {string[]} inputs.chat
 * @param {number} inputs.maxContext
 * @param {boolean} inputs.isDryRun
 * @param {WIGlobalScanData} [inputs.globalScanData]
 * @param {ScanSettings} inputs.settings
 * @param {() => ScanContext} inputs.getScanContext
 * @param {() => Promise<WIScanEntry[]>} inputs.getSortedEntries
 * @param {() => import('./world-info-timed-effects.js').WorldInfoMetadata} inputs.getMetadata
 * @param {Map<string, WIScanEntry>} [inputs.forced]
 * @param {(name: string) => Promise<string>} inputs.getExtensionPromptByName
 * @param {(text: string) => string} inputs.substituteParams
 * @param {(text: string) => number} inputs.getTokenCount
 * @param {() => number} [inputs.random]
 * @param {(text: string, depth: number | null) => string} inputs.applyRegex
 * @param {(count: number) => void} inputs.onOverflow
 * @param {(pass: ScanPass) => unknown} inputs.onScanDone
 * @param {(entries: WIScanEntry[]) => unknown} inputs.onActivated
 */
export async function activateWorldInfo({
    chat,
    maxContext,
    isDryRun,
    globalScanData = defaultGlobalScanData,
    settings,
    getScanContext,
    getSortedEntries,
    getMetadata,
    forced = new Map(),
    getExtensionPromptByName,
    substituteParams,
    getTokenCount,
    random = () => Math.random(),
    applyRegex,
    onOverflow,
    onScanDone,
    onActivated,
}) {
    const context = getScanContext();
    const metadata = getMetadata();
    const buffer = new WorldInfoBuffer(chat, globalScanData, settings);

    console.debug(
        `[WI] --- START WI SCAN (on ${chat.length} messages, trigger = ${globalScanData.trigger})${isDryRun ? ' (DRY RUN)' : ''} ---`,
    );

    // Add the depth or AN if enabled
    // Put this code here since otherwise, the chat reference is modified
    for (const key of Object.keys(context.extensionPrompts)) {
        if (context.extensionPrompts[key]?.scan) {
            const prompt = await getExtensionPromptByName(key);
            if (prompt) {
                buffer.addInject(prompt);
            }
        }
    }

    /** @type {scan_state} */
    let scanState = scan_state.INITIAL;
    let token_budget_overflowed = false;
    let count = 0;
    /** @type {Map<string, WIScanEntry>} */
    const allActivatedEntries = new Map();
    /** @type {Set<WIScanEntry>} */
    const failedProbabilityChecks = new Set();
    let allActivatedText = '';

    let budget = Math.round((settings.budget * maxContext) / 100) || 1;

    if (settings.budgetCap > 0 && budget > settings.budgetCap) {
        console.debug(`[WI] Budget ${budget} exceeds cap ${settings.budgetCap}, using cap`);
        budget = settings.budgetCap;
    }

    console.debug(
        `[WI] Context size: ${maxContext}; WI budget: ${budget} (max% = ${settings.budget}%, cap = ${settings.budgetCap})`,
    );
    const sortedEntries = await getSortedEntries();
    const timedEffects = new WorldInfoTimedEffects(chat, sortedEntries, () => metadata, isDryRun);

    timedEffects.checkTimedEffects();

    if (sortedEntries.length === 0) {
        return buildWorldInfoPrompt([], context.systemRole);
    }

    const availableRecursionDelayLevels = [...new Set(sortedEntries.map(recursionLevel).filter(Boolean))].sort(
        (a, b) => Number(a) - Number(b),
    );
    // A listener can leave a hole in the remaining levels. Only the initial level defaults to zero.
    /** @type {number | string | undefined} */
    let currentRecursionDelayLevel = availableRecursionDelayLevels.shift() ?? 0;
    if (Number(currentRecursionDelayLevel) > 0 && availableRecursionDelayLevels.length) {
        console.debug(
            '[WI] Preparing first delayed recursion level',
            currentRecursionDelayLevel,
            '. Still delayed:',
            availableRecursionDelayLevels,
        );
    }

    console.debug(`[WI] --- SEARCHING ENTRIES (on ${sortedEntries.length} entries) ---`);

    while (scanState) {
        //if settings.maxRecursionSteps is non-zero min activations are disabled, and vice versa
        if (settings.maxRecursionSteps && settings.maxRecursionSteps <= count) {
            console.debug('[WI] Search stopped by reaching max recursion steps', settings.maxRecursionSteps);
            break;
        }

        // Track how many times the loop has run. May be useful for debugging.
        count++;

        console.debug(`[WI] --- LOOP #${count} START ---`);
        console.debug(
            '[WI] Scan state',
            Object.entries(scan_state).find((x) => x[1] === scanState),
        );

        // Until decided otherwise, we set the loop to stop scanning after this
        let nextScanState = scan_state.NONE;

        // Loop and find all entries that can activate here
        /** @type {Set<WIScanEntry>} */
        const activatedNow = new Set();

        for (const entry of sortedEntries) {
            // Logging preparation
            let headerLogged = false;
            /** @param {...unknown} args */
            function log(...args) {
                if (!headerLogged) {
                    console.debug(`[WI] Entry ${entry.uid}`, `from '${entry.world}' processing`, entry);
                    headerLogged = true;
                }
                console.debug(`[WI] Entry ${entry.uid}`, ...args);
            }

            // Already processed, considered and then skipped entries should still be skipped
            if (failedProbabilityChecks.has(entry) || allActivatedEntries.has(`${entry.world}.${entry.uid}`)) {
                continue;
            }

            if (entry.disable == true) {
                log('disabled');
                continue;
            }

            // Check for generation type trigger filter
            if (Array.isArray(entry.triggers) && entry.triggers.length > 0) {
                const isTriggered = entry.triggers.includes(globalScanData.trigger);
                if (!isTriggered) {
                    log(`skipped by generation type trigger filter (${globalScanData.trigger} ∉ ${entry.triggers})`);
                    continue;
                }
            }

            if (
                entry.characterFilter &&
                !matchesCharacterFilter(entry.characterFilter, context.character, context.tags, context.persona)
            ) {
                log('filtered out by character, tag or persona');
                continue;
            }

            const isSticky = timedEffects.isEffectActive('sticky', entry);
            const isCooldown = timedEffects.isEffectActive('cooldown', entry);
            const isDelay = timedEffects.isEffectActive('delay', entry);

            if (isDelay) {
                log('suppressed by delay');
                continue;
            }

            if (isCooldown && !isSticky) {
                log('suppressed by cooldown');
                continue;
            }

            // Only use checks for recursion flags if the scan step was activated by recursion
            if (scanState !== scan_state.RECURSION && entry.delayUntilRecursion && !isSticky) {
                log('suppressed by delay until recursion');
                continue;
            }

            if (
                scanState === scan_state.RECURSION &&
                entry.delayUntilRecursion &&
                currentRecursionDelayLevel !== undefined &&
                recursionLevel(entry) > currentRecursionDelayLevel &&
                !isSticky
            ) {
                log(
                    'suppressed by delay until recursion level',
                    entry.delayUntilRecursion,
                    '. Currently',
                    currentRecursionDelayLevel,
                );
                continue;
            }

            if (scanState === scan_state.RECURSION && settings.recursive && entry.excludeRecursion && !isSticky) {
                log('suppressed by exclude recursion');
                continue;
            }

            if (entry.decorators.includes('@@activate')) {
                log('activated by @@activate decorator');
                activatedNow.add(entry);
                continue;
            }

            if (entry.decorators.includes('@@dont_activate')) {
                log('suppressed by @@dont_activate decorator');
                continue;
            }

            const external = forced.get(`${entry.world}.${entry.uid}`);
            if (external) {
                log('externally activated');
                activatedNow.add(external);
                continue;
            }

            // Now do checks for immediate activations
            if (entry.constant) {
                log('activated because of constant');
                activatedNow.add(entry);
                continue;
            }

            if (isSticky) {
                log('activated because active sticky');
                activatedNow.add(entry);
                continue;
            }

            if (!Array.isArray(entry.key) || !entry.key.length) {
                log('has no keys defined, skipped');
                continue;
            }

            // Cache the text to scan before the loop, it won't change its content
            const textToScan = buffer.get(entry, scanState);

            // PRIMARY KEYWORDS
            let primaryKeyMatch = entry.key.find((key) => {
                const substituted = substituteParams(key);
                return substituted && buffer.matchKeys(textToScan, substituted.trim(), entry);
            });

            if (!primaryKeyMatch) {
                // Don't write logs for simple no-matches
                continue;
            }

            const secondaryKeys = entry.keysecondary;
            if (!entry.selective || !Array.isArray(secondaryKeys) || !secondaryKeys.length) {
                // Handle cases where secondary is empty
                log('activated by primary key match', primaryKeyMatch);
                activatedNow.add(entry);
                continue;
            }

            // SECONDARY KEYWORDS
            const selectiveLogic = entry.selectiveLogic ?? 0; // If selectiveLogic isn't found, assume it's AND, only do this once per entry
            log(
                'Entry with primary key match',
                primaryKeyMatch,
                'has secondary keywords. Checking with logic logic',
                Object.entries(world_info_logic).find((x) => x[1] === entry.selectiveLogic),
            );

            const matchSecondaryKeys = () => {
                let hasAnyMatch = false;
                let hasAllMatch = true;
                for (const keysecondary of secondaryKeys) {
                    const secondarySubstituted = substituteParams(keysecondary);
                    const hasSecondaryMatch =
                        secondarySubstituted && buffer.matchKeys(textToScan, secondarySubstituted.trim(), entry);

                    if (hasSecondaryMatch) hasAnyMatch = true;
                    if (!hasSecondaryMatch) hasAllMatch = false;

                    // Simplified AND ANY / NOT ALL if statement. (Proper fix for PR#1356 by Bronya)
                    // If AND ANY logic and the main checks pass OR if NOT ALL logic and the main checks do not pass
                    if (selectiveLogic === world_info_logic.AND_ANY && hasSecondaryMatch) {
                        log('activated. (AND ANY) Found match secondary keyword', secondarySubstituted);
                        return true;
                    }
                    if (selectiveLogic === world_info_logic.NOT_ALL && !hasSecondaryMatch) {
                        log('activated. (NOT ALL) Found not matching secondary keyword', secondarySubstituted);
                        return true;
                    }
                }

                // Handle NOT ANY logic
                if (selectiveLogic === world_info_logic.NOT_ANY && !hasAnyMatch) {
                    log('activated. (NOT ANY) No secondary keywords found', secondaryKeys);
                    return true;
                }

                // Handle AND ALL logic
                if (selectiveLogic === world_info_logic.AND_ALL && hasAllMatch) {
                    log('activated. (AND ALL) All secondary keywords found', secondaryKeys);
                    return true;
                }

                return false;
            };

            const matched = matchSecondaryKeys();
            if (!matched) {
                log('skipped. Secondary keywords not satisfied', secondaryKeys);
                continue;
            }

            // Success logging was already done inside the function, so just add the entry
            activatedNow.add(entry);
            continue;
        }

        console.debug(`[WI] Search done. Found ${activatedNow.size} possible entries.`);

        // The set already follows scan order, including external replacements. Keep that order within each group.
        const newEntries = [...activatedNow].sort(
            (a, b) =>
                Number(timedEffects.isEffectActive('sticky', b)) - Number(timedEffects.isEffectActive('sticky', a)),
        );

        let newContent = '';
        const textToScanTokens = getTokenCount(allActivatedText);

        filterByInclusionGroups(newEntries, allActivatedEntries, buffer, scanState, timedEffects, settings, random);

        console.debug('[WI] --- PROBABILITY CHECKS ---');
        !newEntries.length && console.debug('[WI] No probability checks to do');

        let ignoresBudget = newEntries.filter((e) => e.ignoreBudget).length;

        for (const entry of newEntries) {
            ignoresBudget -= entry.ignoreBudget ? 1 : 0;
            if (token_budget_overflowed && !entry.ignoreBudget) {
                if (ignoresBudget > 0) {
                    continue;
                }
                break;
            }

            function verifyProbability() {
                // If we don't need to roll, it's always true
                if (!entry.useProbability || entry.probability === 100) {
                    console.debug(`WI entry ${entry.uid} does not use probability`);
                    return true;
                }

                const isSticky = timedEffects.isEffectActive('sticky', entry);
                if (isSticky) {
                    console.debug(`WI entry ${entry.uid} is sticky, does not need to re-roll probability`);
                    return true;
                }

                const rollValue = random() * 100;
                if (rollValue <= Number(entry.probability)) {
                    console.debug(`WI entry ${entry.uid} passed probability check of ${entry.probability}%`);
                    return true;
                }

                failedProbabilityChecks.add(entry);
                return false;
            }

            const success = verifyProbability();
            if (!success) {
                console.debug(`WI entry ${entry.uid} failed probability check, removing from activated entries`, entry);
                continue;
            }

            // Substitute macros inline, for both this checking and also future processing
            entry.content = substituteParams(entry.content);
            newContent += `${entry.content}\n`;

            if (!entry.ignoreBudget && textToScanTokens + getTokenCount(newContent) >= budget) {
                if (!token_budget_overflowed) {
                    console.debug('[WI] --- BUDGET OVERFLOW CHECK ---');
                    if (settings.overflowAlert) {
                        console.warn(
                            `[WI] budget of ${budget} reached, stopping after ${allActivatedEntries.size} entries`,
                        );
                        onOverflow(allActivatedEntries.size);
                    } else {
                        console.debug(
                            `[WI] budget of ${budget} reached, stopping after ${allActivatedEntries.size} entries`,
                        );
                    }
                    token_budget_overflowed = true;
                }
                continue;
            }

            allActivatedEntries.set(`${entry.world}.${entry.uid}`, entry);
            console.debug(`[WI] Entry ${entry.uid} activation successful, adding to prompt`, entry);
        }

        const successfulNewEntries = newEntries.filter((x) => !failedProbabilityChecks.has(x));
        const successfulNewEntriesForRecursion = successfulNewEntries.filter((x) => !x.preventRecursion);

        console.debug(`[WI] --- LOOP #${count} RESULT ---`);
        if (!newEntries.length) {
            console.debug('[WI] No new entries activated.');
        } else if (!successfulNewEntries.length) {
            console.debug('[WI] Probability checks failed for all activated entries. No new entries activated.');
        } else {
            console.debug(
                `[WI] Successfully activated ${successfulNewEntries.length} new entries to prompt. ${allActivatedEntries.size} total entries activated.`,
                successfulNewEntries,
            );
        }

        /** @param {...unknown} args */
        function logNextState(...args) {
            args.length && console.debug(args.shift(), ...args);
            console.debug(
                '[WI] Setting scan state',
                Object.entries(scan_state).find((x) => x[1] === scanState),
            );
        }

        // After processing and rolling entries is done, see if we should continue with normal recursion
        if (settings.recursive && !token_budget_overflowed && successfulNewEntriesForRecursion.length) {
            nextScanState = scan_state.RECURSION;
            logNextState('[WI] Found', successfulNewEntriesForRecursion.length, 'new entries for recursion');
        }

        // If we are inside min activations scan, and we have recursive buffer, we should do a recursive scan before increasing the buffer again
        // There might be recurse-trigger-able entries that match the buffer, so we need to check that
        if (
            settings.recursive &&
            !token_budget_overflowed &&
            scanState === scan_state.MIN_ACTIVATIONS &&
            buffer.hasRecurse()
        ) {
            nextScanState = scan_state.RECURSION;
            logNextState('[WI] Min Activations run done, whill will always be followed by a recursive scan');
        }

        // If scanning is planned to stop, but min activations is set and not satisfied, check if we should continue
        const minActivationsNotSatisfied =
            settings.minActivations > 0 && allActivatedEntries.size < settings.minActivations;
        if (!nextScanState && !token_budget_overflowed && minActivationsNotSatisfied) {
            console.debug('[WI] --- MIN ACTIVATIONS CHECK ---');

            let over_max =
                (settings.minActivationsDepthMax > 0 && buffer.getDepth() > settings.minActivationsDepthMax) ||
                buffer.getDepth() > chat.length;

            if (!over_max) {
                nextScanState = scan_state.MIN_ACTIVATIONS; // loop
                logNextState(
                    `[WI] Min activations not reached (${allActivatedEntries.size}/${settings.minActivations}), advancing depth to ${buffer.getDepth() + 1}, starting another scan`,
                );
                buffer.advanceScan();
            } else {
                console.debug(
                    `[WI] Min activations not reached (${allActivatedEntries.size}/${settings.minActivations}), but reached on of depth. Stopping`,
                );
            }
        }

        // If the scan is done, but we still have open "delay until recursion" levels, we should continue with the next one
        if (nextScanState === scan_state.NONE && availableRecursionDelayLevels.length) {
            nextScanState = scan_state.RECURSION;
            currentRecursionDelayLevel = availableRecursionDelayLevels.shift();
            logNextState(
                '[WI] Open delayed recursion levels left. Preparing next delayed recursion level',
                currentRecursionDelayLevel,
                '. Still delayed:',
                availableRecursionDelayLevels,
            );
        }

        // Final check if we should really continue scan, and extend the current WI recurse buffer
        const curScanState = scanState;
        scanState = nextScanState;
        if (scanState) {
            const text = successfulNewEntriesForRecursion.map((x) => x.content).join('\n');
            if (text) {
                buffer.addRecurse(text);
                allActivatedText = text + '\n' + allActivatedText;
            }
        } else {
            logNextState('[WI] Scan done. No new entries to prompt. Stopping.');
        }

        // Fire an event after each scan loop, so extensions can hook into the current scanning state
        /** @type {ScanPass} */
        const args = {
            state: {
                current: curScanState,
                next: scanState,
                loopCount: count,
            },
            new: {
                all: newEntries,
                successful: successfulNewEntries,
            },
            activated: {
                entries: allActivatedEntries,
                text: allActivatedText,
            },
            sortedEntries,
            recursionDelay: {
                availableLevels: availableRecursionDelayLevels,
                currentLevel: currentRecursionDelayLevel,
            },
            budget: {
                current: budget,
                overflowed: token_budget_overflowed,
            },
            timedEffects,
        };
        await onScanDone(args);

        // Some fields are allowed to be changed by listeners, those will be handled here manually. They can be updated via changed the args from the listeners.
        // Any array provided directly can be modified by updating it's elements, adding or removing elements. This has to be done consistently.
        if (args.state.next !== scanState) {
            logNextState('[WI] Scan state changed from', scanState, 'to', args.state.next);
            scanState = args.state.next;
        }
        allActivatedText = args.activated.text;
        currentRecursionDelayLevel = args.recursionDelay.currentLevel;
        budget = args.budget.current;
        token_budget_overflowed = args.budget.overflowed;
    }

    console.debug('[WI] --- BUILDING PROMPT ---');

    const activated = Array.from(allActivatedEntries.values());
    const prompt = buildWorldInfoPrompt(activated, context.systemRole, applyRegex);
    context.updateAuthorsNote(prompt);

    timedEffects.setTimedEffects(activated);
    forced.clear();
    timedEffects.cleanUp();

    console.log(
        `[WI] ${isDryRun ? 'Hypothetically adding' : 'Adding'} ${allActivatedEntries.size} entries to prompt`,
        activated,
    );
    console.debug(`[WI] --- DONE${isDryRun ? ' (DRY RUN)' : ''} ---`);

    if (!isDryRun && activated.length > 0) {
        await onActivated([...new Set(activated)]);
    }
    return prompt;
}

/**
 * Only leaves entries with the highest key matching score in each group.
 * @param {Record<string, WIScanEntry[]>} groups The groups to filter
 * @param {WorldInfoBuffer} buffer The buffer to use for scoring
 * @param {(entry: WIScanEntry) => void} removeEntry The function to remove an entry
 * @param {number} scanState The current scan state
 * @param {Map<string, boolean>} hasStickyMap The sticky entries map
 * @param {{groupScoring?: boolean}} settings
 */
function filterGroupsByScoring(groups, buffer, removeEntry, scanState, hasStickyMap, settings) {
    for (const [key, group] of Object.entries(groups)) {
        // Group scoring is disabled both globally and for the group entries
        if (!settings.groupScoring && !group.some((x) => x.useGroupScoring)) {
            console.debug(`[WI] Skipping group scoring for group '${key}'`);
            continue;
        }

        // If the group has any sticky entries, the rest are already removed by the timed effects filter
        const hasAnySticky = hasStickyMap.get(key);
        if (hasAnySticky) {
            console.debug(`[WI] Skipping group scoring check, group '${key}' has sticky entries`);
            continue;
        }

        const scores = group.map((entry) => buffer.getScore(entry, scanState));
        const maxScore = Math.max(...scores);
        console.debug(`[WI] Group '${key}' max score:`, maxScore);
        //console.table(group.map((entry, i) => ({ uid: entry.uid, key: JSON.stringify(entry.key), score: scores[i] })));

        for (let i = 0; i < group.length; i++) {
            const isScored = group[i].useGroupScoring ?? settings.groupScoring;

            if (!isScored) {
                continue;
            }

            if (scores[i] < maxScore) {
                console.debug(
                    `[WI] Entry ${group[i].uid}`,
                    `removed as score loser from inclusion group '${key}'`,
                    group[i],
                );
                removeEntry(group[i]);
                group.splice(i, 1);
                scores.splice(i, 1);
                i--;
            }
        }
    }
}

/**
 * Removes entries on cooldown and forces sticky entries as winners.
 * @param {Record<string, WIScanEntry[]>} groups The groups to filter
 * @param {WorldInfoTimedEffects} timedEffects The timed effects to use
 * @param {(entry: WIScanEntry) => void} removeEntry The function to remove an entry
 * @returns {Map<string, boolean>} If any sticky entries were found
 */
function filterGroupsByTimedEffects(groups, timedEffects, removeEntry) {
    /** @type {Map<string, boolean>} */
    const hasStickyMap = new Map();

    for (const [key, group] of Object.entries(groups)) {
        hasStickyMap.set(key, false);

        // If the group has any sticky entries, leave only the sticky entries
        const stickyEntries = group.filter((x) => timedEffects.isEffectActive('sticky', x));
        if (stickyEntries.length) {
            for (const entry of group) {
                if (stickyEntries.includes(entry)) {
                    continue;
                }

                console.debug(
                    `[WI] Entry ${entry.uid}`,
                    `removed as a non-sticky loser from inclusion group '${key}'`,
                    entry,
                );
                removeEntry(entry);
            }

            hasStickyMap.set(key, true);
        }

        // It should not be possible for an entry on cooldown/delay to event get into the grouping phase but @Wolfsblvt told me to leave it here.
        const cooldownEntries = group.filter((x) => timedEffects.isEffectActive('cooldown', x));
        if (cooldownEntries.length) {
            console.debug(
                `[WI] Inclusion group '${key}' has entries on cooldown. They will be removed.`,
                cooldownEntries,
            );
            for (const entry of cooldownEntries) {
                removeEntry(entry);
            }
        }

        const delayEntries = group.filter((x) => timedEffects.isEffectActive('delay', x));
        if (delayEntries.length) {
            console.debug(`[WI] Inclusion group '${key}' has entries with delay. They will be removed.`, delayEntries);
            for (const entry of delayEntries) {
                removeEntry(entry);
            }
        }
    }

    return hasStickyMap;
}

/**
 * Filters entries by inclusion groups.
 * @param {WIScanEntry[]} newEntries Entries activated on current recursion level
 * @param {Map<string, WIScanEntry>} allActivatedEntries Map of all activated entries
 * @param {WorldInfoBuffer} buffer The buffer to use for scanning
 * @param {number} scanState The current scan state
 * @param {WorldInfoTimedEffects} timedEffects The timed effects currently active
 * @param {{groupScoring?: boolean}} settings
 * @param {() => number} random
 */
function filterByInclusionGroups(newEntries, allActivatedEntries, buffer, scanState, timedEffects, settings, random) {
    console.debug('[WI] --- INCLUSION GROUP CHECKS ---');

    const grouped = newEntries
        .filter(/** @returns {x is WIScanEntry & {group: string}} */ (x) => Boolean(x.group))
        .reduce((/** @type {Record<string, WIScanEntry[]>} */ acc, item) => {
            item.group
                .split(/,\s*/)
                .filter((x) => x)
                .forEach((group) => {
                    if (!acc[group]) {
                        acc[group] = [];
                    }
                    acc[group].push(item);
                });
            return acc;
        }, {});

    if (Object.keys(grouped).length === 0) {
        console.debug('[WI] No inclusion groups found');
        return;
    }

    /** @param {WIScanEntry} entry */
    function removeEntry(entry) {
        // An entry can lose in more than one group.
        const index = newEntries.indexOf(entry);
        if (index !== -1) newEntries.splice(index, 1);
    }

    /**
     * @param {WIScanEntry[]} group
     * @param {WIScanEntry | null} chosen
     */
    function removeAllBut(group, chosen, logging = true) {
        for (const entry of group) {
            if (entry === chosen) {
                continue;
            }

            if (logging)
                console.debug(
                    `[WI] Entry ${entry.uid}`,
                    `removed as loser from inclusion group '${entry.group}'`,
                    entry,
                );
            removeEntry(entry);
        }
    }

    const hasStickyMap = filterGroupsByTimedEffects(grouped, timedEffects, removeEntry);
    filterGroupsByScoring(grouped, buffer, removeEntry, scanState, hasStickyMap, settings);

    for (const [key, group] of Object.entries(grouped)) {
        console.debug(`[WI] Checking inclusion group '${key}' with ${group.length} entries`, group);

        // If the group has any sticky entries, the rest are already removed by the timed effects filter
        const hasAnySticky = hasStickyMap.get(key);
        if (hasAnySticky) {
            console.debug(`[WI] Skipping inclusion group check, group '${key}' has sticky entries`);
            continue;
        }

        if (Array.from(allActivatedEntries.values()).some((x) => x.group === key)) {
            console.debug(`[WI] Skipping inclusion group check, group '${key}' was already activated`);
            // We need to forcefully deactivate all other entries in the group
            removeAllBut(group, null, false);
            continue;
        }

        if (!Array.isArray(group) || group.length <= 1) {
            console.debug('[WI] Skipping inclusion group check, only one entry');
            continue;
        }

        // Check for group prio
        const prios = group.filter((x) => x.groupOverride).sort(byWorldInfoOrder);
        if (prios.length) {
            console.debug(
                `[WI] Entry ${prios[0].uid}`,
                `activated as prio winner from inclusion group '${key}'`,
                prios[0],
            );
            removeAllBut(group, prios[0]);
            continue;
        }

        // Do weighted random using entry's weight
        const totalWeight = group.reduce((acc, item) => acc + (item.groupWeight ?? DEFAULT_WEIGHT), 0);
        const rollValue = random() * totalWeight;
        let currentWeight = 0;
        let winner = null;

        for (const entry of group) {
            currentWeight += entry.groupWeight ?? DEFAULT_WEIGHT;

            if (rollValue <= currentWeight) {
                console.debug(
                    `[WI] Entry ${entry.uid}`,
                    `activated as roll winner from inclusion group '${key}'`,
                    entry,
                );
                winner = entry;
                break;
            }
        }

        if (!winner) {
            console.debug(`[WI] Failed to activate inclusion group '${key}', no winner found`);
            continue;
        }

        // Remove every group item from newEntries but the winner
        removeAllBut(group, winner);
    }
}
