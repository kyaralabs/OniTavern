import type { MacroHandler, MacroDefinitionOptions } from './MacroRegistry.ts';

/**
 * A dynamic macro value can be:
 * - A string (direct value)
 * - A MacroHandler function (resolved at runtime)
 * - A MacroDefinitionOptions object (full macro definition with handler, args, etc.)
 */
export type DynamicMacroValue = string | MacroHandler | MacroDefinitionOptions;

export type MacroEnvNames = {
    user: string;
    char: string;
    group: string;
    groupNotMuted: string;
    notChar: string;
};

export type MacroEnvCharacter = {
    description?: string;
    personality?: string;
    scenario?: string;
    persona?: string;
    charPrompt?: string;
    charInstruction?: string;
    mesExamplesRaw?: string;
    charDepthPrompt?: string;
    creatorNotes?: string;
    version?: string;
    firstMessage?: string;
    alternateGreetings?: string[];
};

export type MacroEnvSystem = {
    model: string | null;
};

export type MacroEnvFunctions = {
    original?: () => string;
    postProcess: (text: string) => string;
};

export type MacroEnv = {
    /** The full original input string that is being processed by the macro engine. This is the same value as substituteParams "content" and is provided so macros can build deterministic behavior based on the whole prompt when needed. */
    content: string;
    /** A hash of the content string, used for caching and comparison. */
    contentHash: number;
    names: MacroEnvNames;
    character: MacroEnvCharacter;
    system: MacroEnvSystem;
    functions: MacroEnvFunctions;
    dynamicMacros: Record<string, DynamicMacroValue>;
    extra: Record<string, unknown>;
};

export type CharacterCardFields = {
    /** System prompt */
    system: string;
    /** Message examples */
    mesExamples: string;
    /** Description */
    description: string;
    /** Personality */
    personality: string;
    /** Persona */
    persona: string;
    /** Scenario */
    scenario: string;
    /** Jailbreak instructions */
    jailbreak: string;
    /** Character version */
    version: string;
    /** Character depth note */
    charDepthPrompt: string;
    /** Character creator notes */
    creatorNotes: string;
    /** Character first message / greeting */
    firstMessage: string;
    /** Character alternate greetings */
    alternateGreetings: string[];
};
