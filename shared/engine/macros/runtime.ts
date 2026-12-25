import { createMacroLexer } from './MacroLexer.ts';
import { createMacroParser } from './MacroParser.ts';
import type { Variables } from './variables.ts';
import type { CharacterCardFields } from './MacroEnv.types.ts';
import type { Moment } from 'moment';

export type ChatMessage = {
    mes?: string;
    is_user?: boolean;
    is_system?: boolean;
    send_date?: string | number | Date;
    swipes?: string[];
    swipe_id?: number;
};
export type Character = { name: string; avatar: string };
export type Group = { id: string; members: string[]; disabled_members?: string[] };
export type MacroInputs = {
    chevrotain: typeof import('chevrotain');
    moment: typeof import('moment');
    seedrandom: (seed: string, options?: { entropy: boolean }) => () => number;
    droll: { validate: (formula: string) => boolean; roll: (formula: string) => false | { total: number } };
    variables: Variables;
    name1: string;
    name2: string;
    characters: Character[];
    groups: Group[];
    selectedGroup: string | null;
    chat: ChatMessage[];
    chatMetadata: {
        lastInContextMessageId?: number;
        main_chat?: string;
        pick_reroll_seed?: number;
        chat_id_hash?: number;
    };
    getCurrentChatId: () => string | undefined;
    getCharacterCardFieldsLazy: () => CharacterCardFields;
    getGeneratingModel: () => string | null;
    getMaxPromptTokens: () => number;
    getMaxContextTokens: () => number;
    getMaxResponseTokens: () => number;
    parseMesExamples: (text: string) => string[];
    timestampToMoment: (date: string | number | Date) => Moment;
    getInput: () => string;
    getFirstDisplayedMessageId: () => string | null | undefined;
    isMobile: () => boolean;
    getOutlet: (name: string) => string | undefined;
    hasExtension: (name: string) => boolean;
    onGenerationStarted: (handler: (type: string, params: unknown, dryRun: boolean) => void) => void;
    onChatChanged: (handler: () => void) => void;
};

// One registry and parser per page. Read replaceable state through the host's getters on every expansion.

export let inputs: MacroInputs;

export let MacroLexer: ReturnType<typeof createMacroLexer>;

export let MacroParser: ReturnType<typeof createMacroParser>;

export function initializeMacroRuntime(host: MacroInputs) {
    inputs = host;
    MacroLexer = createMacroLexer(host.chevrotain);
    MacroParser = createMacroParser(host.chevrotain, MacroLexer);
}
