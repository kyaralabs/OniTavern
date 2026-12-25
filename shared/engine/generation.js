import { buildChatCompletion } from './chat-completion.js';
import {
    formatChatHistory,
    formatChatExamples,
    getSwipeToolCalls,
    parseMesExamples,
} from './chat-completion-history.js';
import { substituteParams } from './macros/macro-system.js';
import { extension_prompt_types, GENERATION_TYPE_TRIGGERS, inject_ids } from './prompt-constants.js';
import { regex_placement } from './regex.js';
import { wi_anchor_position } from './world-info-prompt.js';

/**
 * @typedef {import('./chat-completion-history.js').ChatMessage} ChatMessage
 * @typedef {import('./chat-completion.js').CompletionInputs} CompletionInputs
 * @typedef {typeof import('./world-info-activation.js').activateWorldInfo} ActivateWorldInfo
 * @typedef {{prompt: Awaited<ReturnType<typeof buildChatCompletion>>[0]}} GenerationData
 * @typedef {object} GenerationInterceptor
 * @property {string} name
 * @property {(chat: ChatMessage[], size: number, abort: (immediately?: boolean) => void, type: string) => unknown} run
 * @typedef {object} Reasoning
 * @property {(content: string, reasoning: string, isPrefix: boolean, duration?: number | null) => string} addToMessage
 * @property {() => boolean} isLimitReached
 */

/**
 * @template {Reasoning} R
 * @typedef {object} GenerationInputs
 * @property {ChatMessage[]} chat
 * @property {Parameters<typeof formatChatHistory>[1] & import('./chat-completion-history.js').ExampleContext} history
 * @property {string} systemUserName
 * @property {() => {description: string, personality: string, persona: string, scenario: string, mesExamples: string, system: string, jailbreak: string, charDepthPrompt: string, creatorNotes: string}} getCharacterCardFields
 * @property {(prompt: string) => void} setDepthPrompts
 * @property {Pick<CompletionInputs['toolManager'], 'canPerformToolCalls' | 'isToolCallingSupported'> & {RECURSE_LIMIT: number}} toolManager
 * @property {ReturnType<typeof import('./regex.js').createRegexEngine>['getRegexedString']} getRegexedString
 * @property {(message: ChatMessage, text: string) => Promise<string>} appendFileContent
 * @property {new () => R} PromptReasoning
 * @property {() => number} getMaxPromptTokens
 * @property {() => Iterable<GenerationInterceptor>} generationInterceptors
 * @property {() => void} onAbort
 * @property {() => void} setFloatingPrompt
 * @property {import('./chat-completion.js').ExtensionPrompts} extensionPrompts
 * @property {(id: string, value: string, position: number, depth: number | undefined, scan?: boolean, role?: number) => void} setExtensionPrompt
 * @property {boolean} includeNames
 * @property {(messages: string[], budget: number, dryRun: boolean, scan: import('./world-info-activation.js').WIGlobalScanData) => ReturnType<ActivateWorldInfo>} getWorldInfoPrompt
 * @property {(text: string) => string} baseChatReplace
 * @property {() => void} flushWIInjections
 * @property {() => void} addPersonaDescriptionExtensionPrompt
 * @property {(position: number) => Promise<string>} getExtensionPrompt
 * @property {boolean} stripExamples
 * @property {string} continuePostfix
 * @property {() => void} onBeforeBuild
 * @property {() => CompletionInputs} getCompletionInputs
 * @property {(error: unknown) => never} onError
 * @property {() => void} onContextReady
 * @property {(data: GenerationData, dryRun: boolean) => Promise<unknown>} onAfterData
 */

/** @param {string} prefix @param {string} postfix */
export function continuationPrefix(prefix, postfix) {
    return prefix.endsWith(' ') ? prefix : prefix + postfix;
}

/**
 * Builds a raw completion without chat history. Macros can set variables, so expansion order matters.
 * @param {string | {role: string, content: string}[]} prompt
 * @param {string} [systemPrompt]
 * @param {string} [prefill]
 */
export function createRawPrompt(prompt, systemPrompt, prefill) {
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
 * @param {Iterable<GenerationInterceptor>} interceptors
 * @param {ChatMessage[]} chat Chat array
 * @param {number} contextSize Context size
 * @param {string} type Generation type
 * @returns {Promise<boolean>} True if generation should be aborted
 */
async function runGenerationInterceptors(interceptors, chat, contextSize, type) {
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

/** @param {Record<string, number>} counts */
function parseTokenCounts(counts) {
    /**
     * @param {number[]} numbers
     */
    function getSum(...numbers) {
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
 * @template {Reasoning} R
 * @param {object} options
 * @param {string} options.type
 * @param {boolean} options.dryRun
 * @param {number} options.depth
 * @param {string} options.promptBias
 * @param {boolean} options.isUserPromptBias
 * @param {boolean} [options.forceName]
 * @param {string} [options.quietPrompt]
 * @param {string | null} [options.quietImage]
 * @param {boolean} [options.skipWIAN]
 * @param {GenerationInputs<R>} inputs
 */
export async function prepareGeneration(
    { type, dryRun, depth, promptBias, isUserPromptBias, forceName, quietPrompt, quietImage, skipWIAN },
    inputs,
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
    /** @type {ChatMessage[]} */
    const historyMessages = [];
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
    /** @type {import('./world-info-activation.js').WIGlobalScanData} */
    const globalScanData = {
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
    /** @type {GenerationData} */
    const data = { prompt };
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
