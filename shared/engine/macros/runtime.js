import { createMacroLexer } from './MacroLexer.js';
import { createMacroParser } from './MacroParser.js';

/**
 * @typedef {{mes?: string, is_user?: boolean, is_system?: boolean, send_date?: string | number | Date, swipes?: string[], swipe_id?: number}} ChatMessage
 * @typedef {{name: string, avatar: string}} Character
 * @typedef {{id: string, members: string[], disabled_members?: string[]}} Group
 * @typedef {object} MacroInputs
 * @property {typeof import('chevrotain')} chevrotain
 * @property {typeof import('moment')} moment
 * @property {(seed: string, options?: {entropy: boolean}) => () => number} seedrandom
 * @property {{validate: (formula: string) => boolean, roll: (formula: string) => false | {total: number}}} droll
 * @property {import('./variables.js').Variables} variables
 * @property {string} name1
 * @property {string} name2
 * @property {Character[]} characters
 * @property {Group[]} groups
 * @property {string | null} selectedGroup
 * @property {ChatMessage[]} chat
 * @property {{lastInContextMessageId?: number, main_chat?: string, pick_reroll_seed?: number, chat_id_hash?: number}} chatMetadata
 * @property {() => string | undefined} getCurrentChatId
 * @property {() => import('./MacroEnv.types.js').CharacterCardFields} getCharacterCardFieldsLazy
 * @property {() => string | null} getGeneratingModel
 * @property {() => number} getMaxPromptTokens
 * @property {() => number} getMaxContextTokens
 * @property {() => number} getMaxResponseTokens
 * @property {(text: string) => string[]} parseMesExamples
 * @property {(date: string | number | Date) => import('moment').Moment} timestampToMoment
 * @property {() => string} getInput
 * @property {() => string | null | undefined} getFirstDisplayedMessageId
 * @property {() => boolean} isMobile
 * @property {(name: string) => string | undefined} getOutlet
 * @property {(name: string) => boolean} hasExtension
 * @property {(handler: (type: string, params: unknown, dryRun: boolean) => void) => void} onGenerationStarted
 * @property {(handler: () => void) => void} onChatChanged
 */

// One registry and parser per page. Read replaceable state through the host's getters on every expansion.
/** @type {MacroInputs} */
export let inputs;
/** @type {ReturnType<typeof createMacroLexer>} */
export let MacroLexer;
/** @type {ReturnType<typeof createMacroParser>} */
export let MacroParser;

/** @param {MacroInputs} host */
export function initializeMacroRuntime(host) {
    inputs = host;
    MacroLexer = createMacroLexer(host.chevrotain);
    MacroParser = createMacroParser(host.chevrotain, MacroLexer);
}
