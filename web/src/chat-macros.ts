import * as chevrotain from 'chevrotain';
import droll from 'droll';
import moment from 'moment';
import seedrandom from 'seedrandom';
import { parseMesExamples } from '#shared/chat-completion-history.js';
import type { ExtensionPrompts } from '#shared/chat-completion.js';
import { getChatCompletionModel } from '#shared/chat-completion-models.js';
import { initRegisterMacros } from '#shared/macros/macro-system.js';
import { initializeMacroRuntime, inputs, type MacroInputs } from '#shared/macros/runtime.js';
import { MacroRegistry, MacroCategory } from '#shared/macros/MacroRegistry.js';
import { createVariables } from '#shared/macros/variables.js';
import { convertValueType } from '#shared/slash-commands/convertValueType.js';
import { modelMaximum } from '#shared/model-limits.js';
import { inject_ids } from '#shared/prompt-constants.js';
import { builtIn, isMobile } from './built-ins.ts';
import { tokenCounter } from './token-counter.ts';
import { chatDate, type ChatRows } from './chat.ts';
import { characterNote } from './authors-note.ts';
import { latestSummary } from './summary.ts';
import { replaceCardText } from './injections.ts';
import { fields, string, type completionSettings, type MacroContext } from './solo.ts';
import type { GenerationType } from './solo-prompt.ts';

// The registry and parser are shared by the page. Bind only the active chat
// immediately before running its macros.
let globals: MacroContext['globals'];
let writes: { local: boolean; global: boolean } | undefined;
let unavailable: string;
let promptValues: Record<string, string | undefined>;
let generationStarted: Parameters<MacroInputs['onGenerationStarted']>[0];
let chatChanged: Parameters<MacroInputs['onChatChanged']>[0];

// Keep the built-in order from Character Expressions. Scripts can index the result.
const expressionLabels = [
    'admiration',
    'amusement',
    'anger',
    'annoyance',
    'approval',
    'caring',
    'confusion',
    'curiosity',
    'desire',
    'disappointment',
    'disapproval',
    'disgust',
    'embarrassment',
    'excitement',
    'fear',
    'gratitude',
    'grief',
    'joy',
    'love',
    'nervousness',
    'optimism',
    'pride',
    'realization',
    'relief',
    'remorse',
    'sadness',
    'surprise',
    'neutral',
];

const variables = createVariables({
    getChatMetadata: () => inputs.chatMetadata,
    getGlobalVariables: () => globals,
    saveMetadataDebounced: () => {
        // A regular turn always commits the metadata. A read-only script needs no write.
        if (writes) writes.local = true;
    },
    saveSettingsDebounced: () => {
        if (writes) writes.global = true;
        else unavailable = 'macros that write global variables';
    },
    convertValueType,
});

type TestChat = ReturnType<typeof completionSettings> & {
    hasSpeaker: false;
    name2: string;
    metadata: MacroContext['metadata'];
    groupContext?: never;
};

// Rendering can interrupt a running script or a streamed reply. Expand against
// private variables and restore the active turn before handing control back.
export function withDisplayMacros<T>(
    solo: MacroContext,
    chat: ChatRows,
    file: string,
    render: () => T,
    draft?: () => string,
    displayed?: () => string | undefined,
): T {
    const previous = inputs && { ...inputs };
    const binding = { globals, writes, promptValues, unavailable };
    try {
        const metadata = { ...solo.metadata, variables: structuredClone(solo.metadata.variables) };
        beginMacros({ ...solo, metadata }, chat, file, 'edit', {}, draft, displayed);
        return render();
    } finally {
        if (previous) {
            Object.assign(inputs, previous);
            ({ globals, writes, promptValues, unavailable } = binding);
        }
    }
}

export function beginMacros(
    solo: (MacroContext | TestChat) & { summary?: string },
    chat: ChatRows,
    file: string,
    action: 'greeting' | 'edit' | 'script' | GenerationType,
    prompts: ExtensionPrompts = {},
    draft: string | (() => string) = '',
    displayed?: () => string | undefined,
    script?: { globals: MacroContext['globals']; writes: typeof writes },
) {
    const { name1, name2, settings, power, metadata, groupContext } = solo;
    const card = solo.hasSpeaker ? solo.card : undefined;
    const model = () => getChatCompletionModel(settings);
    const counter = tokenCounter(settings);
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
        hasExtension(name: string) {
            const id = builtIn(name);
            return !!id && !solo.disabledExtensions.includes(id);
        },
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
        getInput: typeof draft === 'function' ? draft : () => draft,
        getFirstDisplayedMessageId:
            displayed ??
            (() => {
                unavailable = 'macros that depend on the displayed history';
                return undefined;
            }),
        getCurrentChatId: () => file,
        getOutlet: (name: string) => prompts[inject_ids.CUSTOM_WI_OUTLET(name)]?.value,
        getCharacterCardFieldsLazy,
        getGeneratingModel: model,
        getMaxPromptTokens: getInputBudget,
        getMaxContextTokens: () => settings.openai_max_context,
        getMaxResponseTokens: () => settings.openai_max_tokens,
    };
    globals = script?.globals ?? structuredClone(solo.globals);
    writes = script?.writes ?? (action === 'script' ? { local: false, global: false } : undefined);
    unavailable = '';
    function imagePrefix(negative: boolean) {
        if (!turn.hasExtension('stable-diffusion')) return;
        if (group || !card?.avatar) return '';
        const key = card.avatar.replace(/\.[^/.]+$/, '');
        const local = fields(negative ? solo.sd.character_negative_prompts : solo.sd.character_prompts);
        const shared = fields(card.data.extensions?.sd_character_prompt);
        return string(local[key]) || string(negative ? shared.negative : shared.positive);
    }
    promptValues = {
        get authorsNote() {
            return string(metadata.note_prompt ?? solo.note.default);
        },
        charAuthorsNote: solo.hasSpeaker ? string(characterNote(solo.note, solo.card.avatar).prompt) : '',
        defaultAuthorsNote: string(solo.note.default),
        get reasoningPrefix() {
            return string(fields(solo.power.reasoning).prefix ?? '<think>');
        },
        get reasoningSuffix() {
            return string(fields(solo.power.reasoning).suffix ?? '</think>');
        },
        get reasoningSeparator() {
            return string(fields(solo.power.reasoning).separator ?? '\n');
        },
        get summary() {
            return solo.memory ? (solo.summary ?? latestSummary(chat).value) : undefined;
        },
        get charPrefix() {
            return imagePrefix(false);
        },
        get charNegativePrefix() {
            return imagePrefix(true);
        },
        get defaultExpression() {
            if (!turn.hasExtension('expressions')) return;
            return string(solo.expressions.fallback_expression) || (solo.expressions.showDefault ? '#emoji' : '#none');
        },
        get availableExpressions() {
            if (!turn.hasExtension('expressions')) return;
            const { custom } = solo.expressions;
            const labels = Array.isArray(custom)
                ? custom.filter((label): label is string => typeof label === 'string')
                : [];
            return [...new Set([...expressionLabels, ...labels.sort((a, b) => a.localeCompare(b))])].join(', ');
        },
        get lastExpression() {
            // The last sprite is page-local. This interface does not display sprites.
            return turn.hasExtension('expressions') ? '' : undefined;
        },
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
            isMobile,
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
            register(name, {
                category: name.includes('Expression') ? MacroCategory.MISC : MacroCategory.PROMPTS,
                unnamedArgs: name === 'lastExpression' ? [{ name: 'name', optional: true }] : [],
                // A disabled built-in leaves the macro intact after nested arguments expand.
                handler: ({ raw }) => promptValues[name] ?? '{{' + raw + '}}',
            });
        }
    }
    if (action === 'greeting') chatChanged();
    else if (action !== 'edit' && action !== 'script') generationStarted(action, {}, false);
    // A generation within a script temporarily binds the registry to its own prompt history and speaker.
    const binding = { globals, writes, promptValues };
    return {
        resume() {
            Object.assign(inputs, turn);
            ({ globals, writes, promptValues } = binding);
            unavailable = '';
        },
        variables,
        globals,
        writes,
        counter,
        getInputBudget,
        getChatCompletionModel: model,
        baseChatReplace,
        getCharacterCardFields: () => ({ ...getCharacterCardFieldsLazy() }),
        checkMacros() {
            if (unavailable) throw new Error('Use the old interface for ' + unavailable + '.');
        },
    };
}
