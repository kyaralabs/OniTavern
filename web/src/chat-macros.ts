import * as chevrotain from 'chevrotain';
import droll from 'droll';
import moment from 'moment';
import seedrandom from 'seedrandom';
import { parseMesExamples } from '#shared/chat-completion-history.js';
import { initRegisterMacros, substituteParams } from '#shared/macros/macro-system.js';
import { initializeMacroRuntime, inputs, type MacroInputs } from '#shared/macros/runtime.js';
import { MacroRegistry, MacroCategory } from '#shared/macros/MacroRegistry.js';
import { createVariables } from '#shared/macros/variables.js';
import { chatDate, type ChatRows } from './chat.ts';
import { fields, string, type Solo } from './solo.ts';

// The registry and parser are shared by the page. Bind the active turn only
// when sending, never when another chat finishes loading in the background.
let globals: Solo['globals'];
let unavailable: string;
let promptValues: Record<string, string>;
let generationStarted: Parameters<MacroInputs['onGenerationStarted']>[0];

const variables = createVariables({
    getChatMetadata: () => inputs.chatMetadata,
    getGlobalVariables: () => globals,
    saveMetadataDebounced: () => {}, // The writer commits the metadata with the turn.
    saveSettingsDebounced: () => {
        unavailable = 'macros that write global variables';
    },
    convertValueType: (value) => value,
});

export function beginMacros(solo: Solo, chat: ChatRows, file: string, getMaxPromptTokens: () => number) {
    const { card, name1, name2, settings, power, metadata } = solo;
    const depth = fields(card.data.extensions?.depth_prompt);
    const baseChatReplace = (value: string) => {
        const text = substituteParams(value, { replaceCharacterCard: false }).replaceAll('\r', '');
        return power.collapse_newlines ? text.replace(/\n+/g, '\n') : text;
    };
    const replace = (value: unknown) => baseChatReplace(string(value).trim());
    const getCharacterCardFieldsLazy = () => ({
        get system() {
            return power.prefer_character_prompt === false
                ? ''
                : replace(metadata.system_prompt || card.data.system_prompt);
        },
        get mesExamples() {
            return replace(metadata.mes_example || card.mes_example);
        },
        get description() {
            return replace(card.description);
        },
        get personality() {
            return replace(card.personality);
        },
        get persona() {
            return replace(power.persona_description);
        },
        get scenario() {
            return replace(metadata.scenario || card.scenario);
        },
        get jailbreak() {
            return power.prefer_character_jailbreak === false ? '' : replace(card.data.post_history_instructions);
        },
        version: string(card.data.character_version),
        get charDepthPrompt() {
            return replace(depth.prompt);
        },
        get creatorNotes() {
            return replace(card.data.creator_notes);
        },
        get firstMessage() {
            return replace(card.first_mes);
        },
        get alternateGreetings() {
            return Array.isArray(card.data.alternate_greetings) ? card.data.alternate_greetings.map(replace) : [];
        },
    });
    const turn = {
        name1,
        name2,
        chat,
        chatMetadata: metadata,
        characters: [card],
        getCurrentChatId: () => file,
        getCharacterCardFieldsLazy,
        getGeneratingModel: () => settings.custom_model,
        getMaxPromptTokens,
        getMaxContextTokens: () => settings.openai_max_context,
        getMaxResponseTokens: () => settings.openai_max_tokens,
    };
    globals = structuredClone(solo.globals);
    unavailable = '';
    const reasoning = fields(power.reasoning);
    promptValues = {
        authorsNote: string(metadata.note_prompt ?? solo.note.default),
        defaultAuthorsNote: string(solo.note.default),
        reasoningPrefix: string(reasoning.prefix ?? '<think>'),
        reasoningSuffix: string(reasoning.suffix ?? '</think>'),
        reasoningSeparator: string(reasoning.separator ?? '\n'),
        summary: '', // The availability check excludes chats with saved summaries.
    };
    if (inputs) Object.assign(inputs, turn);
    else {
        initializeMacroRuntime({
            ...turn,
            chevrotain,
            droll,
            moment,
            seedrandom,
            variables,
            parseMesExamples,
            groups: [],
            selectedGroup: null,
            timestampToMoment: (date) => moment(date instanceof Date ? date : chatDate(date)),
            isMobile: () => matchMedia('(max-width: 639px)').matches,
            getInput: () => '',
            getFirstDisplayedMessageId: () => {
                unavailable = 'macros that depend on the displayed history';
                return undefined;
            },
            getOutlet: () => undefined,
            hasExtension: () => {
                unavailable = 'extension-dependent macros';
                return false;
            },
            onGenerationStarted: (handler) => {
                generationStarted = handler;
            },
            onChatChanged: () => {},
        });
        initRegisterMacros();
        const register = MacroRegistry.registerFrom('chat-macros.ts');
        for (const name of Object.keys(promptValues)) {
            register(name, { category: MacroCategory.PROMPTS, handler: () => promptValues[name] });
        }
    }
    generationStarted('normal', {}, false);
    return {
        baseChatReplace,
        getCharacterCardFields: () => ({ ...getCharacterCardFieldsLazy() }),
        checkMacros() {
            if (unavailable) throw new Error('Use the current interface for ' + unavailable + '.');
        },
    };
}
