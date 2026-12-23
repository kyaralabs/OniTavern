import { createChatCompletionTypes } from '#shared/chat-completion-messages.js';
import { CompletionPrompts } from '#shared/chat-completion-prompts.js';
import { prepareGeneration } from '#shared/generation.js';
import { createGenerationParameters, default_settings } from '#shared/generation-parameters.js';
import { substituteParams } from '#shared/macros/macro-system.js';
import { regex_placement } from '#shared/regex.js';
import type { ChatRows } from './chat.ts';
import { beginMacros } from './chat-macros.ts';
import { injections } from './injections.ts';
import { scanLore, type Lore } from './lore.ts';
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

export type GenerationType = 'normal' | 'swipe' | 'regenerate' | 'continue' | 'impersonate';

function previousBias(chat: ChatRows, type: GenerationType) {
    if (type !== 'swipe' && type !== 'regenerate') return '';
    // A pending swipe is still visible to macros, but not part of the prompt.
    for (let i = chat.length - (type === 'swipe' ? 2 : 1); i >= 0; i--) {
        const row = chat[i];
        const extra = fields(row.extra);
        if (row.is_user || row.is_system || extra.type === 'narrator') {
            const bias = string(extra.bias);
            return bias.trim() ? bias : '';
        }
    }
    return '';
}

export async function buildTurn(
    solo: Solo,
    chat: ChatRows,
    file: string,
    text: string,
    lore: Lore,
    type: GenerationType,
    draft = '',
) {
    const { name1, name2, settings, active, power, regex, metadata, userAvatar } = solo;
    const prompts = injections(solo, chat);
    const { getChatCompletionModel, counter, getInputBudget, getCharacterCardFields, baseChatReplace, checkMacros } =
        beginMacros(solo, chat, file, type, prompts.extensionPrompts, draft);
    const { getRegexedString } = regex;
    metadata.tainted = true;
    const userBias = type === 'continue' || type === 'impersonate' ? '' : string(power.user_prompt_bias);
    const source = previousBias(chat, type) || userBias;
    const promptBias = substituteParams(source);
    let user: ChatRows[number] | undefined;
    if (text) {
        const mes = substituteParams(getRegexedString(text, regex_placement.USER_INPUT));
        user = {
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
    }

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
    const reasoning = fields(power.reasoning);
    class PromptReasoning {
        count = 0;
        isLimitReached() {
            return !reasoning.add_to_prompts || this.count >= Number(reasoning.max_additions ?? 1);
        }
        addToMessage(content: string, thought: string, isPrefix: boolean) {
            if ((!isPrefix && this.isLimitReached()) || !thought || thought === '\u200B') return content;
            this.count++;
            const prefix = substituteParams(string(reasoning.prefix ?? '<think>'));
            const separator = substituteParams(string(reasoning.separator ?? '\n'));
            const suffix = substituteParams(string(reasoning.suffix ?? '</think>'));
            return isPrefix && !content ? prefix + thought : prefix + thought + suffix + separator + content;
        }
    }

    const names = { name1, name2, getGroupNames: () => [] };
    const generated = await prepareGeneration(
        { type, dryRun: false, depth: 0, promptBias, isUserPromptBias: source === power.user_prompt_bias },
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
            includeNames: lore.includeNames,
            getWorldInfoPrompt: scanLore(lore, solo, prompts, counter.getTokenCount),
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
                    // Match setInContextMessages even when Regenerate has already removed the reply.
                    if (type === 'swipe' || type === 'regenerate' || type === 'continue') count++;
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
        type,
        parts,
    );
    // An inline bias changes only the prompt. Only the configured bias prefixes the reply.
    const bias = source === userBias ? promptBias : substituteParams(userBias);
    checkMacros();
    return { type, user, parameters, counter, promptParts, stops, bias, continueText: generated.continueText };
}
