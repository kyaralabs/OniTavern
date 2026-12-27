import { createChatCompletionTypes } from '#shared/chat-completion-messages.ts';
import { getChatCompletionModel } from '#shared/chat-completion-models.ts';
import { CompletionPrompts } from '#shared/chat-completion-prompts.ts';
import type { RequestInputs } from '#shared/chat-completion-request.ts';
import { createRawPrompt, prepareGeneration } from '#shared/generation.ts';
import {
    createGenerationParameters,
    default_settings,
    type ChatCompletionMessage,
} from '#shared/generation-parameters.ts';
import { substituteParams } from '#shared/macros/macro-system.ts';
import { isImageInliningSupported } from '#shared/model-limits.ts';
import { regex_placement } from '#shared/regex.ts';
import { messageBias, removeMacros } from '#shared/slash-commands/messages.ts';
import { dataUrl } from './attachments.ts';
import type { ChatRows } from './chat.ts';
import { beginMacros } from './chat-macros.ts';
import { injections } from './injections.ts';
import { vectorInterceptors } from './vectors.ts';
import { latestSummary } from './summary.ts';
import { completionTools } from './tool-calling.ts';
import type { ToolRunner } from './tool-commands.ts';
import type { QuickEvent } from './quick-events.ts';
import type { Settings } from '../../shared/contracts/settings.ts';
import { scanLore, type Lore } from './lore.ts';
import { createThumbnail, loadImage, prepareMedia } from './prompt-media.ts';
import { fields, string, type completionSettings, type Solo } from './solo.ts';
import { tokenCounter } from './token-counter.ts';
import type { Uploads } from './upload.ts';

const noop = () => {};
const createPromptParts = (): RequestInputs['promptParts'] => new WeakMap();
const off = () => false;
function onError(error: unknown): never {
    throw error;
}
function unsupportedMedia(): never {
    throw new Error('The model cannot use this message format. Check the chat attachments.');
}

function stoppingStrings(power: Solo['power'], additional?: string[]) {
    let stops: string[] = [];
    try {
        const strings: unknown = JSON.parse(string(power.custom_stopping_strings) || '[]');
        if (Array.isArray(strings))
            stops = strings
                .filter((s) => typeof s === 'string' && s.length)
                .map((s: string) => (power.custom_stopping_strings_macro === false ? s : substituteParams(s)));
    } catch {
        /* Ignore invalid stop lists. */
    }
    return additional ? [...stops, ...new Set(additional)] : stops;
}

export type GenerationType = 'normal' | 'swipe' | 'regenerate' | 'continue' | 'impersonate' | 'quiet';

export type CommandGeneration = {
    tools?: { run: (speaker: Solo['card']) => ToolRunner; settings: () => Settings; active: () => boolean };
    depth?: number;
    quick?: {
        run: (event: QuickEvent, speaker?: Solo['card']) => Promise<void>;
        settings: () => Settings;
        beforeUserPrompt: boolean;
        takeInput: () => string | undefined;
    };
    sent?: boolean;
    quietPrompt?: string;
    skipWIAN?: boolean;
    quietToLoud?: boolean;
    length?: number;
    trim?: boolean;
    stop?: string[];
};

export type RawGeneration = {
    prompt: string;
    system: string;
    prefill: string;
    length: number;
    trim: boolean;
    stop: string[];
};

export function chatNames({ name1, name2, groupContext }: Pick<Solo, 'name1' | 'name2' | 'groupContext'>) {
    return {
        name1,
        name2,
        getGroupNames: () => groupContext?.members.map((card) => card.name).filter(Boolean) ?? [],
    };
}

function previousBias(chat: ChatRows, type: GenerationType) {
    if (type === 'continue' || type === 'impersonate') return '';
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

export async function biasFor(text: string) {
    if (!text.includes('{{')) return '';
    return messageBias((await import('handlebars')).default, text);
}

export function userMessage(
    solo: Solo,
    text: string,
    uploads: Uploads,
    counter: ReturnType<typeof beginMacros>['counter'],
    bias = '',
): ChatRows[number] {
    const { name1, userAvatar, power, regex, metadata } = solo;
    metadata.tainted = true;
    if (bias && !removeMacros(text) && !uploads.extra.media && !uploads.extra.files)
        return {
            name: 'SillyTavern System',
            is_system: true,
            is_user: false,
            send_date: new Date().toISOString(),
            mes: ' ',
            extra: { bias },
        };
    const mes = substituteParams(regex.getRegexedString(text, regex_placement.USER_INPUT));
    return {
        name: name1,
        is_user: true,
        is_system: false,
        send_date: new Date().toISOString(),
        mes: bias ? removeMacros(mes) : mes,
        extra: {
            ...uploads.extra,
            ...(bias ? { bias } : {}),
            isSmallSys: false,
            token_count: power.message_token_count_enabled ? counter.getTokenCount(mes) : undefined,
        },
        force_avatar:
            userAvatar in fields(power.personas)
                ? '/thumbnail?type=persona&file=' + encodeURIComponent(userAvatar)
                : undefined,
    };
}

type TurnInput = {
    solo: Solo;
    saved?: Settings;
    chat: ChatRows;
    file: string;
    text: string;
    lore: Lore;
    type: GenerationType;
    draft: string;
    uploads: Uploads;
    signal: AbortSignal;
    options?: CommandGeneration;
    source?: Solo['metadata'];
    summary?: string;
};

export async function prepareTurn(
    {
        solo,
        saved,
        chat,
        file,
        text,
        lore,
        type,
        draft,
        uploads,
        signal,
        options,
        source: sourceMetadata,
        summary = latestSummary(chat).value,
    }: TurnInput,
    inspect?: (identifier: string, role: string, content: string) => void,
) {
    const dryRun = !!inspect;
    const { settings, active, power, regex, metadata, groupContext } = solo;
    const media = await prepareMedia(chat, uploads, type, power.media_display, signal);
    const inline = await biasFor(text);
    signal.throwIfAborted();
    const promptChat = chat.map(media.normalize);
    const prompts = injections(solo, promptChat);
    const scripts = solo.metadata.script_injects ? await import('./script-injections.ts') : undefined;
    signal.throwIfAborted();
    const binding = beginMacros(
        { ...solo, summary },
        promptChat,
        file,
        dryRun ? 'edit' : type,
        prompts.extensionPrompts,
        draft,
    );
    const { getChatCompletionModel, counter, getInputBudget, getCharacterCardFields, baseChatReplace } = binding;
    prompts.setSummary(summary);
    scripts?.restoreInjections(solo, file, binding, prompts.extensionPrompts, sourceMetadata);
    const { getRegexedString } = regex;
    metadata.tainted = true;
    const quietPrompt = options?.quietPrompt && substituteParams(options.quietPrompt);
    const userBias = type === 'continue' || type === 'impersonate' ? '' : string(power.user_prompt_bias);
    const source = inline || (!text && previousBias(chat, type)) || userBias;
    const promptBias = substituteParams(source);
    let user: ChatRows[number] | undefined;
    const attached = uploads.extra.media || uploads.extra.files;
    const message =
        !dryRun && !options?.sent && !text && !attached && type === 'normal' ? settings.send_if_empty.trim() : text;
    if (message || attached) {
        user = userMessage(solo, message, uploads, counter, inline && promptBias);
        chat.push(user);
        promptChat.push(media.normalize(user, promptChat.length));
    }

    const promptParts = createPromptParts();
    const messageTypes = createChatCompletionTypes({
        settings,
        defaultImageQuality: default_settings.inline_image_quality,
        promptParts,
        getInputBudget,
        messageTokens: counter.messageTokens,
        fetchMedia: uploads.read,
        isDataURL: (url) => url.startsWith('data:'),
        getBase64Async: dataUrl,
        createThumbnail,
        getImageSizeFromDataURL: loadImage,
        getAudioDurationFromDataURL: unsupportedMedia,
        getVideoDurationFromDataURL: unsupportedMedia,
    });
    // Image reads can yield to another chat that rebinds the macro registry.
    const expand: typeof substituteParams = (text, options) => {
        signal.throwIfAborted();
        return substituteParams(text, options);
    };
    const promptManager = new CompletionPrompts(settings, active, (text, options) => expand(text ?? '', options));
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

    const selectedGroup = groupContext ? String(groupContext.group.id) : null;
    const names = chatNames(solo);
    const tools = options?.tools;
    const toolManager = completionTools(
        solo,
        tools && !dryRun
            ? async (closure) => {
                  const result = await tools.run(solo.card)(closure);
                  signal.throwIfAborted();
                  binding.resume();
                  return result;
              }
            : undefined,
    );
    const generated = await prepareGeneration(
        {
            type,
            dryRun,
            depth: options?.depth ?? 0,
            promptBias,
            isUserPromptBias: source === power.user_prompt_bias,
            quietPrompt,
            skipWIAN: options?.skipWIAN,
            forceName: type === 'quiet',
        },
        {
            ...prompts,
            chat: promptChat,
            getCharacterCardFields,
            baseChatReplace,
            toolManager,
            getRegexedString,
            PromptReasoning,
            history: {
                ...names,
                selectedGroup,
                settings,
                narrator: 'narrator',
                getChatCompletionModel,
                getMediaDisplay: media.getMediaDisplay,
                getMediaIndex: media.getMediaIndex,
            },
            systemUserName: 'SillyTavern System',
            appendFileContent: media.appendFileContent,
            getMaxPromptTokens: getInputBudget,
            generationInterceptors: () => (saved ? vectorInterceptors(saved, solo, file, lore, prompts, signal) : []),
            onAbort: noop,
            includeNames: lore.includeNames,
            getWorldInfoPrompt: scanLore(lore, solo, prompts, counter.getTokenCount, async (ids) => {
                if (!options?.quick || dryRun) return;
                await options.quick.run(ids, solo.card);
                signal.throwIfAborted();
                binding.resume();
            }),
            flushWIInjections: noop,
            stripExamples: Boolean(power.strip_examples),
            continuePostfix: settings.continue_postfix,
            onBeforeBuild: noop,
            onError,
            onContextReady: noop,
            onAfterData: async () => {},
            getCompletionInputs: () => ({
                settings,
                promptManager,
                messageTypes,
                selectedGroup,
                personaInPrompt: 0,
                powerUser: {
                    pin_examples: Boolean(power.pin_examples),
                    persona_description: string(power.persona_description),
                    persona_description_position: Number(power.persona_description_position ?? 0),
                },
                substituteParams: expand,
                substituteParamsExtended: (text, dynamicMacros) => expand(text, { dynamicMacros }),
                stringFormat: (format, value) => format.replaceAll('{0}', () => value),
                getExtensionPromptMaxDepth: () => 10000,
                getExtensionPrompt: prompts.getExtensionPrompt,
                isImageInliningSupported: () => isImageInliningSupported(settings, solo.models) ?? false,
                isVideoInliningSupported: off,
                isAudioInliningSupported: off,
                toolManager,
                requestTokens: counter.requestTokens,
                messageTokens: counter.messageTokens,
                // The shared builder can return partial results for a dry run.
                // Don't present those as the cost of the full prompt.
                onError,
                render: noop,
                onInjection: inspect,
                onPromptReady: async () => {},
                setMessageCount(count) {
                    // Match setInContextMessages even when Regenerate has already removed the reply.
                    if (type === 'swipe' || type === 'regenerate' || type === 'continue') count++;
                    metadata.lastInContextMessageId = Math.max(0, chat.length - count);
                },
            }),
        },
    );
    signal.throwIfAborted();
    return {
        generated,
        toolManager,
        promptManager,
        names,
        user,
        counter,
        promptParts,
        source,
        userBias,
        promptBias,
    };
}

export async function buildTurn(input: TurnInput) {
    const { solo, file, type, signal } = input;
    const { generated, toolManager, names, user, counter, promptParts, source, userBias, promptBias } =
        await prepareTurn(input);
    if (!generated?.data.prompt) throw new Error('Could not build this prompt.');
    const parts = generated.data.prompt;
    if (
        !parts.every(
            (part): part is typeof part & ChatCompletionMessage =>
                typeof part.content === 'string' || Array.isArray(part.content) || Array.isArray(part.tool_calls),
        )
    )
        unsupportedMedia();
    const stops = stoppingStrings(solo.power, input.options?.stop);
    const parameters = await requestParameters(solo, names, file, type, parts, stops, toolManager);
    signal.throwIfAborted();
    // An inline bias changes only the prompt. Only the configured bias prefixes the reply.
    const bias = source === userBias ? promptBias : substituteParams(userBias);
    return {
        type,
        user,
        parameters,
        counter,
        promptParts,
        stops,
        bias,
        canPerformToolCalls: generated.canPerformToolCalls,
        continueText: generated.continueText,
    };
}

// Raw commands expand macros in the calling script's context, without building a history or applying prompt bias.
export async function buildRawTurn(solo: Solo, options: RawGeneration) {
    const type = 'quiet' as const;
    const parts = createRawPrompt(options.prompt, options.system, options.prefill);
    const stops = stoppingStrings(solo.power, options.stop);
    const parameters = await requestParameters(solo, chatNames(solo), '', type, parts, stops);
    return {
        type,
        parameters,
        counter: tokenCounter(solo.settings),
        promptParts: createPromptParts(),
        stops,
        bias: '',
    };
}

// Test a provider with the same model, proxy and per-provider overrides as a real turn,
// without attaching chat history, expanding a previous chat's variables or saving a reply.
export async function buildTestTurn(completion: ReturnType<typeof completionSettings>) {
    const names = { name1: completion.name1, name2: 'Assistant', getGroupNames: () => [] };
    const { counter } = beginMacros(
        { ...completion, name2: names.name2, hasSpeaker: false, metadata: {} },
        [],
        '',
        'edit',
    );
    const parameters = await requestParameters(completion, names, '', 'quiet', [{ role: 'user', content: 'Hi' }]);
    return { type: 'quiet', parameters, counter, promptParts: createPromptParts() };
}

function requestParameters(
    solo: Pick<Solo, 'settings' | 'power' | 'models'>,
    names: { name1: string; name2: string; getGroupNames(): string[] },
    file: string,
    type: GenerationType,
    parts: ChatCompletionMessage[],
    stops?: string[],
    toolManager = completionTools(solo),
) {
    const { settings } = solo;
    return createGenerationParameters(
        generationInputs(solo, names, file, stops, toolManager),
        settings,
        getChatCompletionModel(settings),
        type,
        parts,
    );
}

export function generationInputs(
    solo: Pick<Solo, 'power' | 'models' | 'settings'>,
    names: ReturnType<typeof chatNames>,
    file: string,
    stops = stoppingStrings(solo.power),
    toolManager = completionTools(solo),
): import('#shared/generation-parameters.ts').GenerationInputs {
    const { power, models } = solo;
    return {
        ...names,
        modelList: models,
        requestTokenProbabilities: Boolean(power.request_token_probabilities),
        getCurrentChatId: () => file,
        getCustomStoppingStrings: (limit) => (limit ? stops.slice(0, limit) : stops),
        substituteParams,
        validateReverseProxy: async () => {},
        clamp: (n, min, max) => Math.min(max, Math.max(min, n)),
        toolManager,
    };
}
