import { estimateTokenCount, sliceByTokens } from 'tokenx';
import { createChatCompletionTypes } from '#shared/chat-completion-messages.js';
import { CompletionPrompts } from '#shared/chat-completion-prompts.js';
import type { ExtensionPrompts } from '#shared/chat-completion.js';
import { prepareGeneration } from '#shared/generation.js';
import { createGenerationParameters, default_settings } from '#shared/generation-parameters.js';
import { substituteParams } from '#shared/macros/macro-system.js';
import { extension_prompt_types, inject_ids } from '#shared/prompt-constants.js';
import { regex_placement } from '#shared/regex.js';
import { createTokenCounter } from '#shared/tokenizers.js';
import { buildWorldInfoPrompt } from '#shared/world-info-prompt.js';
import type { ChatRows } from './chat.ts';
import { beginMacros } from './chat-macros.ts';
import { fields, string, type Solo } from './solo.ts';

const noop = () => {};
const off = () => false;
const toolManager = {
    RECURSE_LIMIT: 0,
    canPerformToolCalls: off,
    isToolCallingSupported: off,
    registerFunctionToolsOpenAI: async () => {},
};
function unsupportedMedia(): never {
    throw new Error('Use the current interface for media.');
}

function injections({ metadata, card, note, power }: Solo, chat: ChatRows) {
    const extensionPrompts: ExtensionPrompts = {};
    const { IN_CHAT } = extension_prompt_types;
    const depthPrompt = fields(card.data.extensions?.depth_prompt);
    const role = depthPrompt.role === 'user' ? 1 : depthPrompt.role === 'assistant' ? 2 : Number(depthPrompt.role) || 0;
    const persona = string(power.persona_description);
    const position = power.persona_description_position;
    function setExtensionPrompt(id: string, value: string, position: number, depth?: number, scan = false, role = 0) {
        extensionPrompts[id] = { value, position, depth, scan, role };
    }

    return {
        extensionPrompts,
        setExtensionPrompt,
        setDepthPrompts: (text: string) =>
            setExtensionPrompt(inject_ids.DEPTH_PROMPT, text, IN_CHAT, Number(depthPrompt.depth ?? 4), false, role),
        setFloatingPrompt() {
            const interval = Number(metadata.note_interval ?? note.defaultInterval ?? 1);
            if (interval <= 0 || chat.filter((m) => m.is_user).length % interval) return;
            let text = string(metadata.note_prompt ?? note.default);
            if (position === 2 && persona) text = persona + '\n' + text;
            if (position === 3 && persona) text += '\n' + persona;
            setExtensionPrompt(
                '2_floating_prompt',
                text,
                Number(metadata.note_position ?? note.defaultPosition ?? IN_CHAT),
                Number(metadata.note_depth ?? note.defaultDepth ?? 4),
                false,
                Number(metadata.note_role ?? note.defaultRole ?? 0),
            );
        },
        addPersonaDescriptionExtensionPrompt() {
            if (persona && position === 4) {
                setExtensionPrompt(
                    'PERSONA_DESCRIPTION',
                    persona,
                    IN_CHAT,
                    Number(power.persona_description_depth ?? 2),
                    true,
                    Number(power.persona_description_role ?? 0),
                );
            }
        },
        async getExtensionPrompt(position: number, depth?: number, separator = '\n', role?: number, wrap = true) {
            const text = Object.keys(extensionPrompts)
                .sort()
                .map((key) => extensionPrompts[key])
                .filter(
                    (p) =>
                        p.value &&
                        p.position === position &&
                        (depth === undefined || p.depth === depth) &&
                        (role === undefined || p.role === role),
                )
                .map((p) => p.value.trim())
                .join(separator);
            return substituteParams(text && wrap ? separator + text + separator : text);
        },
    };
}

function stoppingStrings(power: Solo['power']) {
    try {
        const strings: unknown = JSON.parse(string(power.custom_stopping_strings) || '[]');
        if (Array.isArray(strings))
            return strings
                .filter((s) => typeof s === 'string' && s.length)
                .map((s: string) => (power.custom_stopping_strings_macro === false ? s : substituteParams(s)));
    } catch {
        /* The current interface ignores invalid stop lists. */
    }
    return [];
}

export async function buildTurn(solo: Solo, chat: ChatRows, file: string, text: string) {
    const { name1, name2, settings, active, power, regex, metadata, userAvatar } = solo;
    const getChatCompletionModel = () => settings.custom_model;
    const counter = createTokenCounter({
        estimateTokenCount,
        sliceByTokens,
        getChatCompletionModel,
        getSettings: () => settings,
    });
    const getInputBudget = (response = settings.openai_max_tokens) =>
        counter.inputBudget(settings.openai_max_context, response, null);
    const { getCharacterCardFields, baseChatReplace, checkMacros } = beginMacros(solo, chat, file, getInputBudget);
    const { getRegexedString } = regex;
    const bias = substituteParams(string(power.user_prompt_bias));
    const mes = substituteParams(getRegexedString(text, regex_placement.USER_INPUT));
    const user = {
        name: name1,
        is_user: true,
        is_system: false,
        send_date: new Date().toISOString(),
        mes,
        extra: {
            isSmallSys: false,
            token_count: power.message_token_count_enabled ? counter.getTokenCount(mes) : undefined,
        },
        force_avatar:
            userAvatar in fields(power.personas)
                ? '/thumbnail?type=persona&file=' + encodeURIComponent(userAvatar)
                : undefined,
    };
    chat.push(user);
    metadata.tainted = true;

    const promptParts = new WeakMap<object, { tokens: number; optional: boolean }>();
    const messageTypes = createChatCompletionTypes({
        settings,
        defaultImageQuality: default_settings.inline_image_quality,
        promptParts,
        getInputBudget,
        messageTokens: counter.messageTokens,
        fetchMedia: unsupportedMedia,
        isDataURL: off,
        getBase64Async: unsupportedMedia,
        createThumbnail: unsupportedMedia,
        getImageSizeFromDataURL: unsupportedMedia,
        getAudioDurationFromDataURL: unsupportedMedia,
        getVideoDurationFromDataURL: unsupportedMedia,
    });
    const promptManager = new CompletionPrompts(settings, active, (text, options) =>
        substituteParams(text ?? '', options),
    );
    const prompts = injections(solo, chat);
    const reasoning = fields(power.reasoning);
    class PromptReasoning {
        count = 0;
        isLimitReached() {
            return !reasoning.add_to_prompts || this.count >= Number(reasoning.max_additions ?? 1);
        }
        addToMessage(content: string, thought: string) {
            if (this.isLimitReached() || !thought || thought === '\u200B') return content;
            this.count++;
            return (
                substituteParams(string(reasoning.prefix ?? '<think>')) +
                thought +
                substituteParams(string(reasoning.suffix ?? '</think>')) +
                substituteParams(string(reasoning.separator ?? '\n')) +
                content
            );
        }
    }

    const names = { name1, name2, getGroupNames: () => [] };
    const generated = await prepareGeneration(
        { type: 'normal', dryRun: false, depth: 0, promptBias: bias, isUserPromptBias: true },
        {
            ...prompts,
            chat,
            getCharacterCardFields,
            baseChatReplace,
            toolManager,
            getRegexedString,
            PromptReasoning,
            history: {
                ...names,
                selectedGroup: null,
                settings,
                narrator: 'narrator',
                getChatCompletionModel,
                getMediaDisplay: () => 'list',
                getMediaIndex: () => 0,
            },
            systemUserName: 'System',
            appendFileContent: async (_, content) => content,
            getMaxPromptTokens: getInputBudget,
            generationInterceptors: () => [],
            onAbort: noop,
            includeNames: false,
            getWorldInfoPrompt: async () => buildWorldInfoPrompt([], 0),
            flushWIInjections: noop,
            stripExamples: Boolean(power.strip_examples),
            continuePostfix: settings.continue_postfix,
            onBeforeBuild: noop,
            onError(error) {
                throw error;
            },
            onContextReady: noop,
            onAfterData: async () => {},
            getCompletionInputs: () => ({
                settings,
                promptManager,
                messageTypes,
                selectedGroup: null,
                personaInPrompt: 0,
                powerUser: {
                    pin_examples: Boolean(power.pin_examples),
                    persona_description: string(power.persona_description),
                    persona_description_position: Number(power.persona_description_position ?? 0),
                },
                substituteParams,
                substituteParamsExtended: (text, dynamicMacros) => substituteParams(text, { dynamicMacros }),
                stringFormat: (format, value) => format.replaceAll('{0}', () => value),
                getExtensionPromptMaxDepth: () => 10000,
                getExtensionPrompt: prompts.getExtensionPrompt,
                isImageInliningSupported: off,
                isVideoInliningSupported: off,
                isAudioInliningSupported: off,
                toolManager,
                requestTokens: counter.requestTokens,
                messageTokens: counter.messageTokens,
                onError: noop,
                render: noop,
                onPromptReady: async () => {},
                setMessageCount(count) {
                    metadata.lastInContextMessageId = Math.max(0, chat.length - count);
                },
            }),
        },
    );
    if (!generated?.data.prompt) throw new Error('Could not build this prompt.');
    const parts = generated.data.prompt;
    if (!parts.every((part): part is typeof part & { content: string } => typeof part.content === 'string'))
        unsupportedMedia();
    const stops = stoppingStrings(power);
    const parameters = await createGenerationParameters(
        {
            ...names,
            modelList: [],
            requestTokenProbabilities: Boolean(power.request_token_probabilities),
            getCurrentChatId: () => file,
            getCustomStoppingStrings: (limit) => (limit ? stops.slice(0, limit) : stops),
            substituteParams,
            validateReverseProxy: async () => {},
            clamp: (n, min, max) => Math.min(max, Math.max(min, n)),
            toolManager,
        },
        settings,
        getChatCompletionModel(),
        'normal',
        parts,
    );
    checkMacros();
    return { user, parameters, counter, promptParts, stops, bias };
}
