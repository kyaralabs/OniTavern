import * as chevrotain from 'chevrotain';
import droll from 'droll';
import moment from 'moment';
import seedrandom from 'seedrandom';
import { estimateTokenCount, sliceByTokens } from 'tokenx';
import { parseMesExamples } from '#shared/chat-completion-history.js';
import type { ExtensionPrompts } from '#shared/chat-completion.js';
import { getChatCompletionModel } from '#shared/chat-completion-models.js';
import { initRegisterMacros } from '#shared/macros/macro-system.js';
import { initializeMacroRuntime, inputs, type MacroInputs } from '#shared/macros/runtime.js';
import { MacroRegistry, MacroCategory } from '#shared/macros/MacroRegistry.js';
import { createVariables } from '#shared/macros/variables.js';
import { modelMaximum } from '#shared/model-limits.js';
import { inject_ids } from '#shared/prompt-constants.js';
import { createTokenCounter } from '#shared/tokenizers.js';
import { chatDate, type ChatRows } from './chat.ts';
import { characterNote, replaceCardText } from './injections.ts';
import { fields, string, type completionSettings, type Solo } from './solo.ts';
import type { GenerationType } from './solo-prompt.ts';

// The registry and parser are shared by the page. Bind only the active chat
// immediately before running its macros.
let globals: Solo['globals'];
let unavailable: string;
let promptValues: Record<string, string>;
let generationStarted: Parameters<MacroInputs['onGenerationStarted']>[0];
let chatChanged: Parameters<MacroInputs['onChatChanged']>[0];

const variables = createVariables({
    getChatMetadata: () => inputs.chatMetadata,
    getGlobalVariables: () => globals,
    saveMetadataDebounced: () => {}, // The writer commits the metadata with the turn.
    saveSettingsDebounced: () => {
        unavailable = 'macros that write global variables';
    },
    convertValueType: (value) => value,
});

type TestChat = ReturnType<typeof completionSettings> & {
    hasSpeaker: false;
    name2: string;
    metadata: Solo['metadata'];
    groupContext?: never;
};

export function beginMacros(
    solo: Solo | TestChat,
    chat: ChatRows,
    file: string,
    action: 'greeting' | 'edit' | GenerationType,
    prompts: ExtensionPrompts = {},
    draft = '',
) {
    const { name1, name2, settings, power, metadata, groupContext } = solo;
    const card = solo.hasSpeaker ? solo.card : undefined;
    const model = () => getChatCompletionModel(settings);
    const counter = createTokenCounter({
        estimateTokenCount,
        sliceByTokens,
        getChatCompletionModel: model,
        getSettings: () => settings,
    });
    const getInputBudget = (response = settings.openai_max_tokens) =>
        counter.inputBudget(settings.openai_max_context, response, modelMaximum(settings, solo.models));
    const depth = fields(card?.data.extensions?.depth_prompt);
    const baseChatReplace = (value: string) => replaceCardText(power, value);
    const replace = (value: unknown) => baseChatReplace(string(value).trim());
    const group = groupContext?.group;
    const characters = groupContext?.members ?? (card ? [card] : []);
    function cardField(
        key: 'description' | 'personality' | 'scenario' | 'mes_example',
        label: string,
        override?: unknown,
    ) {
        if (!card) return '';
        if (!group?.generation_mode) return replace(override || card[key]);
        const custom = replace(override);
        if (custom) return custom;

        const values: string[] = [];
        for (const member of characters) {
            if (
                group.generation_mode !== 2 &&
                member.avatar !== card.avatar &&
                group.disabled_members?.includes(member.avatar)
            )
                continue;
            let value = string(member[key]).trim();
            if (!value) continue;
            if (key === 'mes_example' && !value.startsWith('<START>')) value = '<START>\n' + value;
            const expand = (text: string) => replaceCardText(power, text.replace(/<FIELDNAME>/gi, label), member.name);
            const prefix = expand(group.generation_mode_join_prefix ?? '');
            const suffix = expand(group.generation_mode_join_suffix ?? '');
            const joined = prefix + expand(value) + suffix;
            if (joined) values.push(joined);
        }
        return values.join('\n');
    }

    function getCharacterCardFieldsLazy() {
        // A field may roll dice or change a chat variable. Repeated references in one
        // expansion must see the same value and run those effects only once.
        const values: Partial<ReturnType<MacroInputs['getCharacterCardFieldsLazy']>> = {};
        return {
            get system() {
                if (!card || power.prefer_character_prompt === false) return '';
                return (values.system ??= replace(metadata.system_prompt || card.data.system_prompt));
            },
            get mesExamples() {
                return (values.mesExamples ??= cardField('mes_example', 'Example Messages', metadata.mes_example));
            },
            get description() {
                return (values.description ??= cardField('description', 'Description'));
            },
            get personality() {
                return (values.personality ??= cardField('personality', 'Personality'));
            },
            get persona() {
                return (values.persona ??= replace(power.persona_description));
            },
            get scenario() {
                return (values.scenario ??= cardField('scenario', 'Scenario', metadata.scenario));
            },
            get jailbreak() {
                if (power.prefer_character_jailbreak === false) return '';
                return (values.jailbreak ??= replace(card?.data.post_history_instructions));
            },
            version: string(card?.data.character_version),
            get charDepthPrompt() {
                return (values.charDepthPrompt ??= replace(depth.prompt));
            },
            get creatorNotes() {
                return (values.creatorNotes ??= replace(card?.data.creator_notes));
            },
            get firstMessage() {
                return (values.firstMessage ??= replace(card?.first_mes));
            },
            get alternateGreetings() {
                return (values.alternateGreetings ??= Array.isArray(card?.data.alternate_greetings)
                    ? card.data.alternate_greetings.map(replace)
                    : []);
            },
        };
    }
    const turn = {
        name1,
        name2,
        chat,
        chatMetadata: metadata,
        characters,
        selectedGroup: group ? String(group.id) : null,
        groups: group
            ? [
                  {
                      id: String(group.id),
                      members: characters.map((member) => member.avatar),
                      disabled_members: group.disabled_members ?? [],
                  },
              ]
            : [],
        getInput: () => draft,
        getCurrentChatId: () => file,
        getOutlet: (name: string) => prompts[inject_ids.CUSTOM_WI_OUTLET(name)]?.value,
        getCharacterCardFieldsLazy,
        getGeneratingModel: model,
        getMaxPromptTokens: getInputBudget,
        getMaxContextTokens: () => settings.openai_max_context,
        getMaxResponseTokens: () => settings.openai_max_tokens,
    };
    globals = structuredClone(solo.globals);
    unavailable = '';
    const reasoning = fields(power.reasoning);
    promptValues = {
        authorsNote: string(metadata.note_prompt ?? solo.note.default),
        charAuthorsNote: solo.hasSpeaker ? string(characterNote(solo).prompt) : '',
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
            timestampToMoment: (date) => moment(date instanceof Date ? date : chatDate(date)),
            isMobile: () => matchMedia('(max-width: 639px)').matches,
            getFirstDisplayedMessageId: () => {
                unavailable = 'macros that depend on the displayed history';
                return undefined;
            },
            hasExtension: () => {
                unavailable = 'extension-dependent macros';
                return false;
            },
            onGenerationStarted: (handler) => {
                generationStarted = handler;
            },
            onChatChanged: (handler) => {
                chatChanged = handler;
            },
        });
        initRegisterMacros();
        const register = MacroRegistry.registerFrom('chat-macros.ts');
        for (const name of Object.keys(promptValues)) {
            register(name, { category: MacroCategory.PROMPTS, handler: () => promptValues[name] });
        }
    }
    if (action === 'greeting') chatChanged();
    else if (action !== 'edit') generationStarted(action, {}, false);
    return {
        counter,
        getInputBudget,
        getChatCompletionModel: model,
        baseChatReplace,
        getCharacterCardFields: () => ({ ...getCharacterCardFieldsLazy() }),
        checkMacros() {
            if (unavailable) throw new Error('Use the current interface for ' + unavailable + '.');
        },
    };
}
