import { buildChatCompletion } from './chat-completion.ts';
import {
    formatChatHistory,
    formatChatExamples,
    getSwipeToolCalls,
    parseMesExamples,
} from './chat-completion-history.ts';
import { substituteParams } from './macros/macro-system.ts';
import { extension_prompt_types, GENERATION_TYPE_TRIGGERS, inject_ids } from './prompt-constants.ts';
import { regex_placement } from './regex.ts';
import { wi_anchor_position } from './world-info-prompt.ts';

import type { ChatMessage } from './chat-completion-history.ts';
import type { CompletionInputs } from './chat-completion.ts';
export type ActivateWorldInfo = typeof import('./world-info-activation.ts').activateWorldInfo;
export type GenerationData = { prompt: Awaited<ReturnType<typeof buildChatCompletion>>[0] };
export type GenerationInterceptor = {
    name: string;
    run: (chat: ChatMessage[], size: number, abort: (immediately?: boolean) => void, type: string) => unknown;
};
export type Reasoning = {
    addToMessage: (content: string, reasoning: string, isPrefix: boolean, duration?: number | null) => string;
    isLimitReached: () => boolean;
};

export type GenerationInputs<R extends Reasoning> = {
    chat: ChatMessage[];
    history: Parameters<typeof formatChatHistory>[1] & import('./chat-completion-history.ts').ExampleContext;
    systemUserName: string;
    getCharacterCardFields: () => {
        description: string;
        personality: string;
        persona: string;
        scenario: string;
        mesExamples: string;
        system: string;
        jailbreak: string;
        charDepthPrompt: string;
        creatorNotes: string;
    };
    setDepthPrompts: (prompt: string) => void;
    toolManager: Pick<CompletionInputs['toolManager'], 'canPerformToolCalls' | 'isToolCallingSupported'> & {
        RECURSE_LIMIT: number;
    };
    getRegexedString: ReturnType<typeof import('./regex.ts').createRegexEngine>['getRegexedString'];
    appendFileContent: (message: ChatMessage, text: string) => Promise<string>;
    PromptReasoning: new () => R;
    getMaxPromptTokens: () => number;
    generationInterceptors: () => Iterable<GenerationInterceptor>;
    onAbort: () => void;
    setFloatingPrompt: () => void;
    extensionPrompts: import('./chat-completion.ts').ExtensionPrompts;
    setExtensionPrompt: (
        id: string,
        value: string,
        position: number,
        depth: number | undefined,
        scan?: boolean,
        role?: number,
    ) => void;
    includeNames: boolean;
    getWorldInfoPrompt: (
        messages: string[],
        budget: number,
        dryRun: boolean,
        scan: import('./world-info-activation.ts').WIGlobalScanData,
    ) => ReturnType<ActivateWorldInfo>;
    baseChatReplace: (text: string) => string;
    flushWIInjections: () => void;
    addPersonaDescriptionExtensionPrompt: () => void;
    getExtensionPrompt: (position: number) => Promise<string>;
    stripExamples: boolean;
    continuePostfix: string;
    onBeforeBuild: () => void;
    getCompletionInputs: () => CompletionInputs;
    onError: (error: unknown) => never;
    onContextReady: () => void;
    onAfterData: (data: GenerationData, dryRun: boolean) => Promise<unknown>;
};

export function continuationPrefix(prefix: string, postfix: string) {
    return prefix.endsWith(' ') ? prefix : prefix + postfix;
}

/** Builds a raw completion without chat history. Macros can set variables, so expansion order matters. */
export function createRawPrompt(
    prompt: string | { role: string; content: string }[],
    systemPrompt?: string,
    prefill?: string,
) {
    if (typeof prompt === 'string') {
        prompt = [{ role: 'user', content: prompt.trim() }];
    } else if (prompt.length === 0 && !systemPrompt) {
        throw Error('No messages provided');
    }

    prefill = substituteParams(prefill ?? '');
    for (const message of prompt) {
        message.content = substituteParams(message.content ?? '');
    }
    if (systemPrompt) {
        prompt.unshift({ role: 'system', content: substituteParams(systemPrompt).trim() });
    }
    if (prefill) {
        prompt.push({ role: 'assistant', content: prefill });
    }
    return prompt;
}

/**
 * Runs the generate interceptors for all extensions.
 * @param chat Chat array
 * @param contextSize Context size
 * @param type Generation type
 * @returns True if generation should be aborted
 */
async function runGenerationInterceptors(
    interceptors: Iterable<GenerationInterceptor>,
    chat: ChatMessage[],
    contextSize: number,
    type: string,
): Promise<boolean> {
    let aborted = false;
    let exitImmediately = false;

    const abort = (immediately = false) => {
        aborted = true;
        exitImmediately = immediately;
    };

    for (const { name, run } of interceptors) {
        try {
            await run(chat, contextSize, abort, type);
        } catch (e) {
            console.error(`Failed running interceptor for ${name}`, e);
        }

        if (exitImmediately) {
            break;
        }
    }

    return aborted;
}

function parseTokenCounts(counts: Record<string, number>) {
    function getSum(...numbers: number[]) {
        return numbers
            .map((x) => Number(x))
            .filter((x) => !Number.isNaN(x))
            .reduce((acc, val) => acc + val, 0);
    }
    const total = getSum(...Object.values(counts));

    return {
        oaiStartTokens: getSum(counts.start, counts.controlPrompts),
        oaiPromptTokens:
            getSum(counts?.prompt, counts?.charDescription, counts?.charPersonality, counts?.scenario) || 0,
        oaiBiasTokens: counts?.bias || 0,
        oaiNudgeTokens: counts?.nudge || 0,
        oaiJailbreakTokens: counts?.jailbreak || 0,
        oaiImpersonateTokens: counts?.impersonate || 0,
        oaiExamplesTokens: getSum(counts.dialogueExamples, counts.examples),
        oaiConversationTokens: getSum(counts.conversation, counts.chatHistory),
        oaiNsfwTokens: counts?.nsfw || 0,
        oaiMainTokens: counts?.main || 0,
        oaiTotalTokens: total,
    };
}

/**
 * Prepare one prompt after the user message has been saved. Interceptors edit a copy
 * of the history. Read live settings and injections again after asynchronous hooks.
 */
export async function prepareGeneration<R extends Reasoning>(
    {
        type,
        dryRun,
        depth,
        promptBias,
        isUserPromptBias,
        forceName,
        quietPrompt,
        quietImage,
        skipWIAN,
    }: {
        type: string;
        dryRun: boolean;
        depth: number;
        promptBias: string;
        isUserPromptBias: boolean;
        forceName?: boolean;
        quietPrompt?: string;
        quietImage?: string | null;
        skipWIAN?: boolean;
    },
    inputs: GenerationInputs<R>,
) {
    const { chat, history, systemUserName, toolManager, getRegexedString, appendFileContent, setExtensionPrompt } =
        inputs;
    const isContinue = type == 'continue';
    const {
        description,
        personality,
        persona,
        scenario,
        mesExamples,
        system,
        jailbreak,
        charDepthPrompt,
        creatorNotes,
    } = inputs.getCharacterCardFields();

    inputs.setDepthPrompts(charDepthPrompt);

    // First message in fresh 1-on-1 chat reacts to user/character settings changes
    if (chat.length) {
        chat[0].mes = substituteParams(chat[0].mes ?? '');
    }

    // Collect messages with usable content
    const canUseTools = toolManager.isToolCallingSupported();
    const canPerformToolCalls = !dryRun && toolManager.canPerformToolCalls(type) && depth < toolManager.RECURSE_LIMIT;

    const historyMessages: ChatMessage[] = [];
    for (const [index, message] of chat.entries()) {
        const swipeTarget = type === 'swipe' && index === chat.length - 1;
        if (message.is_system && !(canUseTools && Array.isArray(message.extra?.tool_invocations))) continue;
        // Repeat only the calls made in this swipe. A brand new swipe starts without the old one's calls.
        if (canUseTools && (!swipeTarget || depth)) {
            for (const { text, tool_invocations, api, model } of getSwipeToolCalls(message)) {
                if (text) historyMessages.push({ ...message, mes: text, extra: { api, model } });
                historyMessages.push({
                    name: systemUserName,
                    is_system: true,
                    is_user: false,
                    mes: '',
                    extra: { tool_invocations, api, model },
                });
            }
        }
        if (!swipeTarget) historyMessages.push(message);
    }

    const coreChat = await Promise.all(
        historyMessages.map(async (chatItem, index) => {
            const message = chatItem.mes;
            const regexType = chatItem.is_user ? regex_placement.USER_INPUT : regex_placement.AI_OUTPUT;
            const options = { isPrompt: true, depth: historyMessages.length - index - (isContinue ? 2 : 1) };

            let regexedMessage = getRegexedString(message, regexType, options);
            regexedMessage = await appendFileContent(chatItem, regexedMessage);

            const titles = [];
            if (chatItem?.extra?.append_title && chatItem?.extra?.title) {
                titles.push(chatItem.extra.title);
            }
            if (Array.isArray(chatItem?.extra?.media)) {
                for (const mediaItem of chatItem.extra.media) {
                    if (mediaItem?.title && mediaItem?.append_title) {
                        titles.push(mediaItem.title);
                    }
                }
            }
            if (titles.length > 0) {
                regexedMessage = `${regexedMessage}\n\n${titles.join('\n\n')}`;
            }

            return {
                ...chatItem,
                mes: regexedMessage,
                index,
            };
        }),
    );

    const promptReasoning = new inputs.PromptReasoning();
    for (let i = coreChat.length - 1; i >= 0; i--) {
        const depth = coreChat.length - i - (isContinue ? 2 : 1);
        const isPrefix = isContinue && i === coreChat.length - 1;

        // In group chats, only include reasoning from the currently generating character
        const isOtherGroupMember = history.selectedGroup && coreChat[i].name !== history.name2;

        coreChat[i] = {
            ...coreChat[i],
            mes: isOtherGroupMember
                ? coreChat[i].mes
                : promptReasoning.addToMessage(
                      coreChat[i].mes,
                      getRegexedString(String(coreChat[i].extra?.reasoning ?? ''), regex_placement.REASONING, {
                          isPrompt: true,
                          depth,
                      }),
                      isPrefix,
                      coreChat[i].extra?.reasoning_duration,
                  ),
        };
        if (promptReasoning.isLimitReached()) {
            break;
        }
    }

    // Determine token limit
    const maxContext = inputs.getMaxPromptTokens();

    if (!dryRun) {
        console.debug('Running extension interceptors');
        const aborted = await runGenerationInterceptors(inputs.generationInterceptors(), coreChat, maxContext, type);

        if (aborted) {
            console.debug('Generation aborted by extension interceptors');
            inputs.onAbort();
            return;
        }
    } else {
        console.debug('Skipping extension interceptors for dry run');
    }

    console.log(`Core/all messages: ${coreChat.length}/${chat.length}`);

    if (promptBias && !isUserPromptBias) {
        forceName = true;
    }

    if (type == 'impersonate') {
        forceName = false;
    }

    let mesExamplesArray = parseMesExamples(mesExamples);

    // Lore can amend the note. Add the persona after both have been resolved.
    inputs.setFloatingPrompt();

    // Make the quiet prompt visible to World Info only during its scan.
    setExtensionPrompt(inject_ids.QUIET_PROMPT, quietPrompt || '', extension_prompt_types.IN_PROMPT, 0, true);
    const chatForWI = coreChat.map((x) => (inputs.includeNames ? `${x.name}: ${x.mes}` : x.mes)).reverse();

    const globalScanData: import('./world-info-activation.ts').WIGlobalScanData = {
        personaDescription: persona,
        characterDescription: description,
        characterPersonality: personality,
        characterDepthPrompt: charDepthPrompt,
        scenario,
        creatorNotes,
        trigger: GENERATION_TYPE_TRIGGERS.includes(type) ? type : 'normal',
    };
    const { worldInfoString, worldInfoBefore, worldInfoAfter, worldInfoExamples, worldInfoDepth, outletEntries } =
        await inputs.getWorldInfoPrompt(chatForWI, maxContext, dryRun, globalScanData);
    setExtensionPrompt(inject_ids.QUIET_PROMPT, '', extension_prompt_types.IN_PROMPT, 0, true);

    // Add examples from World Info on either side of the card's examples.
    for (const example of worldInfoExamples) {
        const exampleMessage = example.content;

        if (exampleMessage.length === 0) {
            continue;
        }

        const formattedExample = inputs.baseChatReplace(exampleMessage);
        const cleanedExample = parseMesExamples(formattedExample);

        if (example.position === wi_anchor_position.before) {
            mesExamplesArray.unshift(...cleanedExample);
        } else {
            mesExamplesArray.push(...cleanedExample);
        }
    }

    if (skipWIAN !== true) {
        console.log('skipWIAN not active, adding WIAN');
        // Add all depth WI entries to prompt
        inputs.flushWIInjections();
        if (Array.isArray(worldInfoDepth)) {
            worldInfoDepth.forEach((e) => {
                const joinedEntries = e.entries.join('\n');
                setExtensionPrompt(
                    inject_ids.CUSTOM_WI_DEPTH_ROLE(e.depth, e.role),
                    joinedEntries,
                    extension_prompt_types.IN_CHAT,
                    e.depth,
                    false,
                    e.role,
                );
            });
        }
        if (outletEntries && typeof outletEntries === 'object' && Object.keys(outletEntries).length > 0) {
            Object.entries(outletEntries).forEach(([key, value]) => {
                setExtensionPrompt(inject_ids.CUSTOM_WI_OUTLET(key), value.join('\n'), extension_prompt_types.NONE, 0);
            });
        }
    } else {
        console.log('skipping WIAN');
    }

    inputs.addPersonaDescriptionExtensionPrompt();

    // The filters can be asynchronous and have side effects. Keep these reads sequential.
    const beforeScenarioAnchor = await inputs.getExtensionPrompt(extension_prompt_types.BEFORE_PROMPT);
    const afterScenarioAnchor = await inputs.getExtensionPrompt(extension_prompt_types.IN_PROMPT);

    const mesExamplesString = mesExamplesArray.join('');
    setExtensionPrompt(inject_ids.STORY_STRING, '', extension_prompt_types.IN_CHAT, 0);

    if (inputs.stripExamples) {
        mesExamplesArray = [];
    }

    // Prompt regexes, attachments and reasoning change the prompt only. Append to the saved source text.
    let cyclePrompt = '';
    let continueText = '';
    if (isContinue) {
        cyclePrompt = continuationPrefix(coreChat.at(-1)?.mes ?? '', inputs.continuePostfix);
        continueText = chat.at(-1)?.mes ?? '';
    }

    const oaiMessages = formatChatHistory(coreChat, history);
    const oaiMessageExamples = formatChatExamples(mesExamplesArray, history);
    const examplesString = inputs.stripExamples ? '' : mesExamplesString;

    if (!dryRun) {
        inputs.onBeforeBuild();
    }

    const [prompt, counts] = await buildChatCompletion(
        {
            charDescription: description,
            charPersonality: personality,
            scenario,
            worldInfoBefore,
            worldInfoAfter,
            extensionPrompts: inputs.extensionPrompts,
            bias: promptBias,
            type,
            quietPrompt,
            quietImage,
            cyclePrompt,
            systemPromptOverride: system,
            jailbreakPromptOverride: jailbreak,
            messages: oaiMessages,
            messageExamples: oaiMessageExamples,
        },
        dryRun,
        inputs.getCompletionInputs(),
    ).catch(inputs.onError);

    const data: GenerationData = { prompt };
    const tokens = counts ? parseTokenCounts(counts) : undefined;

    if (!dryRun) inputs.onContextReady();
    await inputs.onAfterData(data, dryRun);
    if (dryRun) return;

    return {
        data,
        promptReasoning,
        continueText,
        forceName,
        canPerformToolCalls,
        tokens,
        worldInfoString,
        beforeScenarioAnchor,
        afterScenarioAnchor,
        examplesString,
        cyclePrompt,
        description,
        personality,
        scenario,
        persona,
        maxContext,
        oaiMessages,
        oaiMessageExamples,
    };
}
