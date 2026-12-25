import {
    chat_completion_sources,
    extension_prompt_roles,
    extension_prompt_types,
    MEDIA_DISPLAY,
    MEDIA_TYPE,
} from './prompt-constants.js';
import { character_names_behavior } from './chat-completion-history.js';
import { INJECTION_POSITION, Prompt } from './chat-completion-prompts.js';

/** @typedef {import('./chat-completion-messages.js').ChatCompletion} ChatCompletion */

/**
 * @typedef {import('./chat-completion-history.js').MediaAttachment} MediaAttachment
 * @typedef {import('./chat-completion-history.js').ExampleMessage} ExampleMessage
 * @typedef {ReturnType<typeof import('./chat-completion-history.js').formatChatHistory>[number]} FormattedMessage
 * @typedef {Partial<FormattedMessage> & {role: string, content: string, injected?: boolean, sources?: Prompt[]}} HistoryMessage
 * @typedef {Record<string, {value: string, position: number, role: number, depth?: number, scan?: boolean, filter?: (() => boolean|Promise<boolean>) | null}>} ExtensionPrompts
 */

/**
 * @typedef {object} ChatCompletionSettings
 * @property {string} chat_completion_source
 * @property {string} openrouter_model
 * @property {string} tool_reasoning_mode
 * @property {boolean} show_thoughts
 * @property {string} wi_format
 * @property {string} new_chat_prompt
 * @property {string} new_group_chat_prompt
 * @property {string} new_example_chat_prompt
 * @property {string} group_nudge_prompt
 * @property {string} continue_nudge_prompt
 * @property {boolean} continue_prefill
 * @property {string} assistant_prefill
 * @property {string} impersonation_prompt
 * @property {string} send_if_empty
 * @property {string} scenario_format
 * @property {string} personality_format
 * @property {number} names_behavior
 * @property {boolean} squash_system_messages
 */

/**
 * @typedef {object} CompletionInputs
 * @property {ChatCompletionSettings} settings
 * @property {{pin_examples?: boolean, console_log_prompts?: boolean, persona_description?: string, persona_description_position?: number}} powerUser
 * @property {import('./chat-completion-prompts.js').CompletionPrompts} promptManager
 * @property {import('./chat-completion-messages.js').ChatCompletionTypes} messageTypes
 * @property {string | null} selectedGroup Read live after each asynchronous operation.
 * @property {number} personaInPrompt
 * @property {(text: string) => string} substituteParams
 * @property {(text: string, values: {lastChatMessage: string}) => string} substituteParamsExtended
 * @property {(format: string, value: string) => string} stringFormat
 * @property {() => number} getExtensionPromptMaxDepth
 * @property {(position: number, depth: number, separator: string, role: number, wrap: boolean) => Promise<string>} getExtensionPrompt
 * @property {() => boolean} isImageInliningSupported
 * @property {() => boolean} isVideoInliningSupported
 * @property {() => boolean} isAudioInliningSupported
 * @property {{isToolCallingSupported: () => boolean, canPerformToolCalls: (type: string) => boolean, registerFunctionToolsOpenAI: (data: object) => Promise<void>}} toolManager
 * @property {() => number} requestTokens
 * @property {(message: import('./tokenizers.js').TokenMessage) => number} messageTokens
 * @property {(error: unknown, completion: ChatCompletion, dryRun: boolean) => void} onError
 * @property {() => void} render
 * @property {(data: {chat: ReturnType<ChatCompletion['getChat']>, dryRun: boolean}) => Promise<unknown>} onPromptReady
 * @property {(count: number) => void} setMessageCount
 * @property {(identifier: string, role: string, content: string) => void} [onInjection]
 */

export const tool_reasoning_modes = {
    DISABLED: 'disabled',
    SINCE_LAST_USER: 'since_last_user',
    ACTIVE_CHAIN: 'active_chain',
};

// Providers that support interleaved reasoning forwarding in tool-call chains.
const interleaved_reasoning_providers = [chat_completion_sources.OPENROUTER, chat_completion_sources.CUSTOM];

/**
 * Gets the tool-call reasoning forwarding mode.
 * @param {ChatCompletionSettings} settings Settings object to use
 * @returns {string} Reasoning forwarding mode
 */
export function getToolReasoningMode(settings) {
    const mode = String(settings.tool_reasoning_mode ?? '');
    if (Object.values(tool_reasoning_modes).includes(mode)) {
        return mode;
    }
    return tool_reasoning_modes.DISABLED;
}

/**
 * Gets the effective tool-call reasoning forwarding mode.
 * Interleaved thinking requires explicit reasoning requests.
 * @param {ChatCompletionSettings} settings Settings object to use
 * @returns {string} Effective reasoning forwarding mode
 */
function getEffectiveToolReasoningMode(settings) {
    if (!settings.show_thoughts) {
        return tool_reasoning_modes.DISABLED;
    }

    return getToolReasoningMode(settings);
}

/**
 * Check if the model supports encrypted reasoning signatures.
 * @param {ChatCompletionSettings} settings Settings object to use
 * @returns {boolean} True if reasoning signatures should be included in the request
 */
export function isReasoningSignatureSupported(settings) {
    // If it's Vertex AI or Makersuite, that's OK - convertGooglePrompt() will handle it later
    const isGoogle = [chat_completion_sources.VERTEXAI, chat_completion_sources.MAKERSUITE].includes(
        settings.chat_completion_source,
    );
    // Need a more crunchy check for OpenRouter: look for Gemini models
    const isOpenRouterGemini =
        settings.chat_completion_source === chat_completion_sources.OPENROUTER &&
        /google\/gemini/i.test(settings.openrouter_model);
    return isGoogle || isOpenRouterGemini;
}

/**
 * @param {string} value
 * @param {Pick<ChatCompletionSettings, 'wi_format'>} settings
 * @param {CompletionInputs['stringFormat']} stringFormat
 * @param {string|null} [wiFormat]
 */
export function formatWorldInfo(value, settings, stringFormat, wiFormat = null) {
    if (!value) {
        return '';
    }

    const format = wiFormat ?? settings.wi_format;

    if (!format.trim()) {
        return value;
    }

    return stringFormat(format, value);
}

/**
 * This function populates the injections in the conversation.
 *
 * @param {Prompt[]} prompts - Array containing injection prompts.
 * @param {HistoryMessage[]} messages - Array containing all messages.
 * @param {CompletionInputs} inputs
 * @returns {Promise<HistoryMessage[]>} - Array containing all messages with injections.
 */
async function injectPrompts(prompts, messages, inputs) {
    const { getExtensionPromptMaxDepth, getExtensionPrompt } = inputs;
    let totalInsertedMessages = 0;

    /** @type {Record<string, number>} */
    const roleTypes = {
        system: extension_prompt_roles.SYSTEM,
        user: extension_prompt_roles.USER,
        assistant: extension_prompt_roles.ASSISTANT,
    };

    const maxDepth = getExtensionPromptMaxDepth();
    for (let i = 0; i <= maxDepth; i++) {
        // Get prompts for current depth
        const depthPrompts = prompts.filter((prompt) => prompt.injection_depth === i && prompt.content);

        const roleMessages = [];
        const separator = '\n';
        const wrap = false;

        // Group prompts by priority
        const extensionPromptsOrder = '100';
        /** @type {Record<string, Prompt[]>} */
        const orderGroups = {
            [extensionPromptsOrder]: [],
        };
        for (const prompt of depthPrompts) {
            const order = prompt.injection_order ?? 100;
            if (!orderGroups[order]) {
                orderGroups[order] = [];
            }
            orderGroups[order].push(prompt);
        }

        // Insert higher priorities first. Reversing the history also reverses these groups.
        const orders = Object.keys(orderGroups).sort((a, b) => +b - +a);
        for (const order of orders) {
            const orderPrompts = orderGroups[order];

            // Order of priority for roles (most important go lower)
            const roles = ['system', 'user', 'assistant'];
            for (const role of roles) {
                const sources = orderPrompts.filter((prompt) => prompt.role === role);
                const rolePrompts = sources.map((x) => x.content).join(separator);

                // Get extension prompt
                const extensionPrompt =
                    order === extensionPromptsOrder
                        ? await getExtensionPrompt(extension_prompt_types.IN_CHAT, i, separator, roleTypes[role], wrap)
                        : '';
                const jointPrompt = [rolePrompts, extensionPrompt]
                    .filter((x) => x)
                    .map((x) => x.trim())
                    .join(separator);

                if (jointPrompt && jointPrompt.length) {
                    roleMessages.push({ role, content: jointPrompt, injected: true, sources });
                }
            }
        }

        if (roleMessages.length) {
            const injectIdx = i + totalInsertedMessages;
            messages.splice(injectIdx, 0, ...roleMessages);
            totalInsertedMessages += roleMessages.length;
        }
    }

    messages = messages.reverse();
    return messages;
}

/**
 * Populates the chat history of the conversation.
 * @param {CompletionInputs} inputs
 * @param {HistoryMessage[]} messages - Array containing all messages.
 * @param {import('./chat-completion-prompts.js').PromptCollection} prompts - Map object containing all prompts where the key is the prompt identifier and the value is the prompt object.
 * @param {ChatCompletion} chatCompletion - An instance of ChatCompletion class that will be populated with the prompts.
 * @param {string|null} [type]
 * @param {string|null} [cyclePrompt]
 * @param {ExampleMessage[][]} messageExamples
 */
async function populateChatHistory(
    inputs,
    messages,
    prompts,
    chatCompletion,
    type = null,
    cyclePrompt = null,
    messageExamples = [],
) {
    const {
        settings,
        powerUser,
        promptManager,
        substituteParams,
        substituteParamsExtended,
        isImageInliningSupported,
        isVideoInliningSupported,
        isAudioInliningSupported,
        toolManager,
    } = inputs;
    const { Message, MessageCollection } = inputs.messageTypes;
    if (!prompts.has('chatHistory')) {
        populateDialogueExamples(inputs, prompts, chatCompletion, messageExamples);
        return;
    }

    chatCompletion.add(new MessageCollection('chatHistory'), prompts.index('chatHistory'));

    // Reserve budget for new chat message
    const newChat = inputs.selectedGroup ? settings.new_group_chat_prompt : settings.new_chat_prompt;
    const newChatMessage = new Message('system', substituteParams(newChat), 'newMainChat');
    chatCompletion.reserveBudget(newChatMessage);

    // Reserve budget for group nudge
    let groupNudgeMessage = null;
    /** @type {(string|null)[]} */
    const noGroupNudgeTypes = ['impersonate'];
    if (inputs.selectedGroup && prompts.has('groupNudge') && !noGroupNudgeTypes.includes(type)) {
        groupNudgeMessage = Message.fromPrompt(/** @type {Prompt} */ (prompts.get('groupNudge')));
        chatCompletion.reserveBudget(groupNudgeMessage);
    }

    // Reserve budget for continue nudge
    let continueMessageCollection = null;
    if (type === 'continue' && cyclePrompt && !settings.continue_prefill) {
        const promptObject = {
            identifier: 'continueNudge',
            role: 'system',
            content: substituteParamsExtended(settings.continue_nudge_prompt, {
                lastChatMessage: String(cyclePrompt).trim(),
            }),
            system_prompt: true,
        };
        continueMessageCollection = new MessageCollection('continueNudge');
        const continueMessageIndex = messages.findLastIndex((x) => !x.injected);
        if (continueMessageIndex >= 0) {
            const continueMessage = messages.splice(continueMessageIndex, 1)[0];
            const prompt = new Prompt(continueMessage);
            const chatMessage = Message.fromPrompt(promptManager.preparePrompt(prompt));
            continueMessageCollection.add(chatMessage);
        }
        const continueNudgePrompt = new Prompt(promptObject);
        const preparedNudgePrompt = promptManager.preparePrompt(continueNudgePrompt);
        const continueNudgeMessage = Message.fromPrompt(preparedNudgePrompt);
        continueMessageCollection.add(continueNudgeMessage);
        chatCompletion.reserveBudget(continueMessageCollection);
    }

    const imageInlining = isImageInliningSupported();
    const videoInlining = isVideoInliningSupported();
    const audioInlining = isAudioInliningSupported();
    const canUseTools = toolManager.isToolCallingSupported();
    const includeSignature = isReasoningSignatureSupported(settings);
    const isToolReasoningProvider = interleaved_reasoning_providers.includes(settings.chat_completion_source);
    const toolReasoningMode = isToolReasoningProvider
        ? getEffectiveToolReasoningMode(settings)
        : tool_reasoning_modes.DISABLED;
    const includeToolReasoning = toolReasoningMode !== tool_reasoning_modes.DISABLED;
    const lastUserIdx = messages.findLastIndex((x) => x.role === 'user');

    // Insert chat messages as long as there is budget available
    const chatPool = [...messages].reverse();
    // Protect the most recent user turn, including newer group replies, tool
    // results and injections. Only then spend spare budget on optional prompts.
    const requiredEnd = chatPool.findIndex((m) => !m.injected && m.role === 'user');
    for (let index = 0; index <= chatPool.length; index++) {
        if (index === requiredEnd + 1) {
            if (chatPool[0]?.role === 'assistant' && settings.send_if_empty) {
                const replacement = new Message('user', settings.send_if_empty, 'emptyUserMessageReplacement');
                if (chatCompletion.canAfford(replacement)) chatCompletion.insertAtEnd(replacement, 'chatHistory');
            }
            if (powerUser.pin_examples) populateDialogueExamples(inputs, prompts, chatCompletion, messageExamples);
        }
        if (index === chatPool.length) break;
        const chatPrompt = chatPool[index];

        // We do not want to mutate the prompt
        const prompt = new Prompt(chatPrompt);
        prompt.identifier = `chatHistory-${messages.length - index}`;
        const chatMessage = Message.fromPrompt(promptManager.preparePrompt(prompt));

        if (promptManager.serviceSettings.names_behavior === character_names_behavior.COMPLETION && prompt.name) {
            const messageName = promptManager.isValidName(prompt.name)
                ? prompt.name
                : promptManager.sanitizeName(prompt.name);
            chatMessage.setName(messageName);
        }

        /**
         * Inline a media attachment into the chat message.
         * @param {MediaAttachment} media - The media attachment to inline.
         */
        async function inlineMediaAttachment(media) {
            if (!media || !media.url) {
                return;
            }
            if (!media.type) {
                media.type = MEDIA_TYPE.IMAGE;
            }
            if (imageInlining && media.type === MEDIA_TYPE.IMAGE) {
                await chatMessage.addImage(media.url);
            }
            if (videoInlining && media.type === MEDIA_TYPE.VIDEO) {
                await chatMessage.addVideo(media.url);
            }
            if (audioInlining && media.type === MEDIA_TYPE.AUDIO) {
                await chatMessage.addAudio(media.url);
            }
        }

        if (Array.isArray(chatPrompt.media) && chatPrompt.media.length) {
            if (chatPrompt.mediaDisplay === MEDIA_DISPLAY.LIST) {
                for (const media of chatPrompt.media) {
                    await inlineMediaAttachment(media);
                }
            }
            if (chatPrompt.mediaDisplay === MEDIA_DISPLAY.GALLERY) {
                const media = chatPrompt.media[/** @type {number} */ (chatPrompt.mediaIndex)];
                await inlineMediaAttachment(media);
            }
        }

        if (canUseTools && Array.isArray(chatPrompt.invocations)) {
            const promptIdx = messages.indexOf(chatPrompt);
            const reasoningIsEligible = toolReasoningMode !== tool_reasoning_modes.DISABLED && promptIdx > lastUserIdx;
            let previousAssistantReasoning = '';
            if (reasoningIsEligible) {
                if (toolReasoningMode === tool_reasoning_modes.ACTIVE_CHAIN) {
                    // Strict chain mode: skip tool/tool-call messages, then use only the first assistant text boundary.
                    for (let idx = promptIdx - 1; idx > lastUserIdx; idx--) {
                        const candidate = messages[idx];
                        if (candidate?.role === 'tool') {
                            continue;
                        }
                        if (candidate?.role === 'assistant' && Array.isArray(candidate.invocations)) {
                            continue;
                        }
                        const hasAssistantText =
                            candidate?.role === 'assistant' &&
                            !Array.isArray(candidate.invocations) &&
                            typeof candidate.content === 'string' &&
                            candidate.content.trim().length > 0;
                        if (hasAssistantText) {
                            previousAssistantReasoning = String(candidate.reasoning ?? '');
                        }
                        break;
                    }
                } else if (toolReasoningMode === tool_reasoning_modes.SINCE_LAST_USER) {
                    // Broad mode: use the latest assistant text reasoning anywhere since the last user.
                    for (let idx = promptIdx - 1; idx > lastUserIdx; idx--) {
                        const candidate = messages[idx];
                        const hasAssistantText =
                            candidate?.role === 'assistant' &&
                            !Array.isArray(candidate.invocations) &&
                            typeof candidate.content === 'string' &&
                            candidate.content.trim().length > 0;
                        if (!hasAssistantText) {
                            continue;
                        }
                        const candidateReasoning = String(candidate.reasoning ?? '');
                        if (candidateReasoning) {
                            previousAssistantReasoning = candidateReasoning;
                            break;
                        }
                    }
                }
            }
            /** @type {import('./chat-completion-messages.js').ToolInvocation[]} */
            const invocations = chatPrompt.invocations.map((invocation) => {
                const clone = structuredClone(invocation);
                if (!reasoningIsEligible) {
                    delete clone.reasoning;
                } else if (previousAssistantReasoning && !clone.reasoning) {
                    // Fall back to adjacent assistant-text reasoning only when the invocation has none of its own.
                    clone.reasoning = previousAssistantReasoning;
                }
                return clone;
            });
            const toolCallMessage = new Message(chatMessage.role, undefined, 'toolCall-' + chatMessage.identifier);
            const toolResultMessages = invocations
                .slice()
                .reverse()
                .map((invocation) => new Message('tool', invocation.result || '[No content]', invocation.id));
            toolCallMessage.setToolCalls(invocations, includeSignature, includeToolReasoning);
            if (index <= requiredEnd || chatCompletion.canAffordAll([toolCallMessage, ...toolResultMessages])) {
                for (const resultMessage of toolResultMessages) {
                    chatCompletion.insertAtStart(resultMessage, 'chatHistory');
                }
                chatCompletion.insertAtStart(toolCallMessage, 'chatHistory');
            } else {
                break;
            }

            continue;
        }

        if (includeSignature && chatPrompt.signature) {
            chatMessage.signature = chatPrompt.signature;
        }

        if (index <= requiredEnd) chatCompletion.checkTokenBudget(chatMessage, 'your latest message');
        if (index <= requiredEnd || chatCompletion.canAfford(chatMessage)) {
            chatMessage.optionalHistory = index > requiredEnd && !chatPrompt.injected;
            chatCompletion.insertAtStart(chatMessage, 'chatHistory');
            // Show the actual combined message only if it fit. Expanding it again could reroll macros.
            if (inputs.onInjection && chatPrompt.sources && typeof chatMessage.content === 'string') {
                for (const source of chatPrompt.sources) {
                    if (source.identifier) inputs.onInjection(source.identifier, chatMessage.role, chatMessage.content);
                }
            }
        } else {
            break;
        }
    }

    if (!powerUser.pin_examples) populateDialogueExamples(inputs, prompts, chatCompletion, messageExamples);

    // Insert and free new chat
    chatCompletion.freeBudget(newChatMessage);
    chatCompletion.insertAtStart(newChatMessage, 'chatHistory');

    // Reserve budget for group nudge
    if (inputs.selectedGroup && groupNudgeMessage) {
        chatCompletion.freeBudget(groupNudgeMessage);
        chatCompletion.insertAtEnd(groupNudgeMessage, 'chatHistory');
    }

    // Insert and free continue nudge
    if (type === 'continue' && continueMessageCollection) {
        chatCompletion.freeBudget(continueMessageCollection);
        chatCompletion.add(continueMessageCollection, -1);
    }
}

/**
 * This function populates the dialogue examples in the conversation.
 * @param {CompletionInputs} inputs
 * @param {import('./chat-completion-prompts.js').PromptCollection} prompts - Map object containing all prompts where the key is the prompt identifier and the value is the prompt object.
 * @param {ChatCompletion} chatCompletion - An instance of ChatCompletion class that will be populated with the prompts.
 * @param {ExampleMessage[][]} messageExamples - Array containing all message examples.
 */
function populateDialogueExamples(inputs, prompts, chatCompletion, messageExamples) {
    const { settings, substituteParams } = inputs;
    const { Message, MessageCollection } = inputs.messageTypes;
    if (!prompts.has('dialogueExamples')) {
        return;
    }

    chatCompletion.add(new MessageCollection('dialogueExamples'), prompts.index('dialogueExamples'));
    if (Array.isArray(messageExamples) && messageExamples.length) {
        const newExampleChat = new Message('system', substituteParams(settings.new_example_chat_prompt), 'newChat');
        for (const dialogue of [...messageExamples]) {
            const dialogueIndex = messageExamples.indexOf(dialogue);
            const chatMessages = [];

            for (let promptIndex = 0; promptIndex < dialogue.length; promptIndex++) {
                const prompt = dialogue[promptIndex];
                const role = 'system';
                const content = prompt.content || '';
                const identifier = `dialogueExamples ${dialogueIndex}-${promptIndex}`;

                const chatMessage = new Message(role, content, identifier);
                chatMessage.setName(prompt.name);
                chatMessages.push(chatMessage);
            }

            if (!chatCompletion.canAffordAll([newExampleChat, ...chatMessages])) {
                break;
            }

            chatCompletion.insert(newExampleChat, 'dialogueExamples');
            for (const chatMessage of chatMessages) {
                chatCompletion.insert(chatMessage, 'dialogueExamples');
            }
        }
    }
}

/**
 * @param {number} position - Prompt position in the extensions object.
 * @returns {string|false} - The prompt position for prompt collection.
 */
export function getPromptPosition(position) {
    if (position == extension_prompt_types.BEFORE_PROMPT) {
        return 'start';
    }

    if (position == extension_prompt_types.IN_PROMPT) {
        return 'end';
    }

    return false;
}

/**
 * Gets a Chat Completion role based on the prompt role.
 * @param {number} role Role of the prompt.
 * @returns {string} Mapped role.
 */
export function getPromptRole(role) {
    switch (role) {
        case extension_prompt_roles.SYSTEM:
            return 'system';
        case extension_prompt_roles.USER:
            return 'user';
        case extension_prompt_roles.ASSISTANT:
            return 'assistant';
        default:
            return 'system';
    }
}

/**
 * Populate a chat conversation by adding prompts to the conversation and managing system and user prompts.
 * @param {CompletionInputs} inputs
 * @param {import('./chat-completion-prompts.js').PromptCollection} prompts - PromptCollection containing all prompts where the key is the prompt identifier and the value is the prompt object.
 * @param {ChatCompletion} chatCompletion - An instance of ChatCompletion class that will be populated with the prompts.
 * @param {Object} options - An object with optional settings.
 * @param {string} options.bias - A bias to be added in the conversation.
 * @param {string | undefined} options.quietPrompt - Instruction prompt for extensions
 * @param {string | null | undefined} options.quietImage - Image prompt for extensions
 * @param {string} options.type - The type of the chat, can be 'impersonate'.
 * @param {string} options.cyclePrompt - The last prompt in the conversation.
 * @param {HistoryMessage[]} options.messages - Array containing all messages.
 * @param {ExampleMessage[][]} options.messageExamples - Array containing all message examples.
 * @returns {Promise<void>}
 */
async function populateChatCompletion(
    inputs,
    prompts,
    chatCompletion,
    { bias, quietPrompt, quietImage, type, cyclePrompt, messages, messageExamples },
) {
    const {
        settings,
        promptManager,
        requestTokens,
        messageTokens,
        substituteParams,
        isImageInliningSupported,
        toolManager,
    } = inputs;
    const { Message, MessageCollection } = inputs.messageTypes;
    // Helper function for preparing a prompt, that already exists within the prompt collection, for completion
    /** @param {string} source */
    const addToChatCompletion = (source) => {
        // We need the prompts array to determine a position for the source.
        if (false === prompts.has(source)) return;

        if (promptManager.isPromptDisabledForActiveCharacter(source) && source !== 'main') {
            promptManager.log(`Skipping prompt ${source} because it is disabled`);
            return;
        }

        const prompt = /** @type {Prompt} */ (prompts.get(source));

        if (prompt.injection_position === INJECTION_POSITION.ABSOLUTE) {
            promptManager.log(`Skipping prompt ${source} because it is an absolute prompt`);
            return;
        }

        const index = prompts.index(source);
        const collection = new MessageCollection(source);
        const message = Message.fromPrompt(prompt);
        collection.add(message);
        chatCompletion.add(collection, index);
    };

    chatCompletion.reserveBudget(requestTokens()); // every reply is primed with <|start|>assistant<|message|>
    // Character and world information
    addToChatCompletion('worldInfoBefore');
    addToChatCompletion('main');
    addToChatCompletion('worldInfoAfter');
    addToChatCompletion('charDescription');
    addToChatCompletion('charPersonality');
    addToChatCompletion('scenario');
    addToChatCompletion('personaDescription');

    // Collection of control prompts that will always be positioned last
    chatCompletion.setOverriddenPrompts(prompts.overriddenPrompts);
    const controlPrompts = new MessageCollection('controlPrompts');

    const impersonateMessage = Message.fromPrompt(/** @type {Prompt} */ (prompts.get('impersonate'))) ?? null;
    if (type === 'impersonate') controlPrompts.add(impersonateMessage);

    // Add quiet prompt to control prompts
    // This should always be last, even in control prompts. Add all further control prompts BEFORE this prompt
    const quietPromptMessage = Message.fromPrompt(/** @type {Prompt} */ (prompts.get('quietPrompt'))) ?? null;
    if (quietPromptMessage && quietPromptMessage.content) {
        if (isImageInliningSupported() && quietImage) {
            await quietPromptMessage.addImage(quietImage);
        }

        controlPrompts.add(quietPromptMessage);
    }

    chatCompletion.reserveBudget(controlPrompts);

    // Add ordered system and user prompts
    const systemPrompts = ['nsfw', 'jailbreak'];
    const userRelativePrompts = prompts.collection
        .filter((prompt) => false === prompt.system_prompt && prompt.injection_position !== INJECTION_POSITION.ABSOLUTE)
        .map((prompt) => /** @type {string} */ (prompt.identifier));
    const absolutePrompts = prompts.collection.filter(
        (prompt) => prompt.injection_position === INJECTION_POSITION.ABSOLUTE,
    );

    for (const identifier of [...systemPrompts, ...userRelativePrompts]) {
        addToChatCompletion(identifier);
    }

    // Add enhance definition instruction
    if (prompts.has('enhanceDefinitions')) addToChatCompletion('enhanceDefinitions');

    // Bias
    if (bias && bias.trim().length) addToChatCompletion('bias');

    const injectToMain = (/** @type {Prompt} */ prompt, /** @type {string|number} */ position) => {
        if (chatCompletion.has('main')) {
            const message = Message.fromPrompt(prompt);
            chatCompletion.insert(message, 'main', position);
        } else {
            // Convert the relative prompt to an injection and place it relative to main prompt
            // Keeping prompts in the same order bucket will squash them together during in-chat injection
            const indexOfMain = absolutePrompts.findIndex((p) => p.identifier === 'main');
            if (indexOfMain >= 0) {
                const main = absolutePrompts[indexOfMain];
                const promptCopy = new Prompt(prompt);
                promptCopy.role = main.role;
                promptCopy.injection_position = main.injection_position;
                promptCopy.injection_depth = main.injection_depth;
                promptCopy.injection_order = main.injection_order;
                const newIndex = position === 'end' ? indexOfMain + 1 : indexOfMain;
                absolutePrompts.splice(newIndex, 0, promptCopy);
            }
        }
    };

    const knownPrompts = ['summary', 'authorsNote', 'vectorsMemory', 'vectorsDataBank'];

    // Known relative extension prompts
    for (const key of knownPrompts) {
        if (prompts.has(key)) {
            const prompt = /** @type {Prompt} */ (prompts.get(key));
            if (prompt.position) {
                injectToMain(prompt, prompt.position);
            }
        }
    }

    // Other relative extension prompts
    for (const prompt of prompts.collection.filter((p) => p.extension && p.position)) {
        injectToMain(prompt, /** @type {string|number} */ (prompt.position));
    }

    // Pre-allocation of tokens for tool data
    if (toolManager.canPerformToolCalls(type)) {
        const toolData = {};
        await toolManager.registerFunctionToolsOpenAI(toolData);
        chatCompletion.reserveBudget(messageTokens({ role: 'user', content: JSON.stringify(toolData) }));
    }

    // Displace the message to be continued from its original position before performing in-chat injections
    // In case if it is an assistant message, we want to prepend the users assistant prefill on the message
    if (type === 'continue' && settings.continue_prefill && messages.length) {
        const chatMessage = /** @type {HistoryMessage} */ (messages.shift());
        const isAssistantRole = chatMessage.role === 'assistant';
        const supportsAssistantPrefill = settings.chat_completion_source === chat_completion_sources.CLAUDE;
        const namesInCompletion = settings.names_behavior === character_names_behavior.COMPLETION;
        const assistantPrefill =
            isAssistantRole && supportsAssistantPrefill ? substituteParams(settings.assistant_prefill) : '';
        const messageContent = [assistantPrefill, chatMessage.content].filter((x) => x).join('\n\n');
        const continueMessage = new Message(chatMessage.role, messageContent, 'continuePrefill');
        chatMessage.name && namesInCompletion && continueMessage.setName(promptManager.sanitizeName(chatMessage.name));
        controlPrompts.add(continueMessage);
        chatCompletion.reserveBudget(continueMessage);
    }

    // Add in-chat injections
    messages = await injectPrompts(absolutePrompts, messages, inputs);

    await populateChatHistory(inputs, messages, prompts, chatCompletion, type, cyclePrompt, messageExamples);

    chatCompletion.freeBudget(controlPrompts);
    if (controlPrompts.collection.length) chatCompletion.add(controlPrompts);
}

/**
 * Combines system prompts with prompt manager prompts
 * @param {CompletionInputs} inputs
 * @param {Object} options - An object with optional settings.
 * @param {string} options.scenario - The scenario or context of the dialogue.
 * @param {string} options.charPersonality - Description of the character's personality.
 * @param {string} options.worldInfoBefore - The world info to be added before the main conversation.
 * @param {string} options.worldInfoAfter - The world info to be added after the main conversation.
 * @param {string} options.charDescription - Description of the character.
 * @param {string | undefined} options.quietPrompt - The quiet prompt to be used in the conversation.
 * @param {string} options.bias - The bias to be added in the conversation.
 * @param {ExtensionPrompts} options.extensionPrompts - An object containing additional prompts.
 * @param {string} options.systemPromptOverride - Character card override of the main prompt
 * @param {string} options.jailbreakPromptOverride - Character card override of the PHI
 * @param {string} options.type - The type of generation that triggered the prompt
 * @returns {Promise<import('./chat-completion-prompts.js').PromptCollection>} prompts - The prepared and merged system and user-defined prompts.
 */
async function preparePromptsForChatCompletion(
    inputs,
    {
        scenario,
        charPersonality,
        worldInfoBefore,
        worldInfoAfter,
        charDescription,
        quietPrompt,
        bias,
        extensionPrompts,
        systemPromptOverride,
        jailbreakPromptOverride,
        type,
    },
) {
    const { settings, powerUser, promptManager, substituteParams, stringFormat } = inputs;
    const scenarioText =
        scenario && settings.scenario_format ? substituteParams(settings.scenario_format) : scenario || '';
    const charPersonalityText =
        charPersonality && settings.personality_format
            ? substituteParams(settings.personality_format)
            : charPersonality || '';
    const groupNudge = substituteParams(settings.group_nudge_prompt);
    const impersonationPrompt = settings.impersonation_prompt ? substituteParams(settings.impersonation_prompt) : '';

    // Create entries for system prompts
    /** @type {import('./chat-completion-prompts.js').PromptDefinition[]} */
    const systemPrompts = [
        // Ordered prompts for which a marker should exist
        {
            role: 'system',
            content: formatWorldInfo(worldInfoBefore, settings, stringFormat),
            identifier: 'worldInfoBefore',
        },
        {
            role: 'system',
            content: formatWorldInfo(worldInfoAfter, settings, stringFormat),
            identifier: 'worldInfoAfter',
        },
        { role: 'system', content: charDescription, identifier: 'charDescription' },
        { role: 'system', content: charPersonalityText, identifier: 'charPersonality' },
        { role: 'system', content: scenarioText, identifier: 'scenario' },
        // Unordered prompts without marker
        { role: 'system', content: impersonationPrompt, identifier: 'impersonate' },
        { role: 'system', content: quietPrompt, identifier: 'quietPrompt' },
        { role: 'system', content: groupNudge, identifier: 'groupNudge' },
        { role: 'assistant', content: bias, identifier: 'bias' },
    ];

    // Summarize extension
    const summary = extensionPrompts['1_memory'];
    if (summary && summary.value)
        systemPrompts.push({
            role: getPromptRole(summary.role),
            content: summary.value,
            identifier: 'summary',
            position: getPromptPosition(summary.position),
        });

    // Authors Note
    const authorsNote = extensionPrompts['2_floating_prompt'];
    if (authorsNote && authorsNote.value)
        systemPrompts.push({
            role: getPromptRole(authorsNote.role),
            content: authorsNote.value,
            identifier: 'authorsNote',
            position: getPromptPosition(authorsNote.position),
        });

    // Vectors Memory
    const vectorsMemory = extensionPrompts['3_vectors'];
    if (vectorsMemory && vectorsMemory.value)
        systemPrompts.push({
            role: 'system',
            content: vectorsMemory.value,
            identifier: 'vectorsMemory',
            position: getPromptPosition(vectorsMemory.position),
        });

    const vectorsDataBank = extensionPrompts['4_vectors_data_bank'];
    if (vectorsDataBank && vectorsDataBank.value)
        systemPrompts.push({
            role: getPromptRole(vectorsDataBank.role),
            content: vectorsDataBank.value,
            identifier: 'vectorsDataBank',
            position: getPromptPosition(vectorsDataBank.position),
        });

    // Persona Description
    if (powerUser.persona_description && powerUser.persona_description_position === inputs.personaInPrompt) {
        systemPrompts.push({
            role: 'system',
            content: powerUser.persona_description,
            identifier: 'personaDescription',
        });
    }

    const knownExtensionPrompts = [
        '1_memory',
        '2_floating_prompt',
        '3_vectors',
        '4_vectors_data_bank',
        'PERSONA_DESCRIPTION',
        'QUIET_PROMPT',
        'DEPTH_PROMPT',
    ];

    // Anything that is not a known extension prompt
    for (const key in extensionPrompts) {
        if (Object.hasOwn(extensionPrompts, key)) {
            const prompt = extensionPrompts[key];
            if (knownExtensionPrompts.includes(key)) continue;
            if (!extensionPrompts[key].value) continue;
            if (![extension_prompt_types.BEFORE_PROMPT, extension_prompt_types.IN_PROMPT].includes(prompt.position))
                continue;

            if (typeof prompt.filter === 'function' && !(await prompt.filter())) continue;

            systemPrompts.push({
                identifier: key.replace(/\W/g, '_'),
                position: getPromptPosition(prompt.position),
                role: getPromptRole(prompt.role),
                content: prompt.value,
                extension: true,
            });
        }
    }

    // This is the prompt order defined by the user
    const prompts = promptManager.getPromptCollection(type);

    // Merge system prompts with prompt manager prompts
    systemPrompts.forEach((prompt) => {
        const collectionPrompt = prompts.get(prompt.identifier);

        // Apply system prompt role/depth overrides if they set in the prompt manager
        if (collectionPrompt) {
            // In-Chat / Relative
            prompt.injection_position = collectionPrompt.injection_position ?? prompt.injection_position;
            // Depth for In-Chat
            prompt.injection_depth = collectionPrompt.injection_depth ?? prompt.injection_depth;
            // Priority for In-Chat
            prompt.injection_order = collectionPrompt.injection_order ?? prompt.injection_order;
            // Role (system, user, assistant)
            prompt.role = collectionPrompt.role ?? prompt.role;
        }

        const newPrompt = promptManager.preparePrompt(prompt);
        const markerIndex = prompts.index(prompt.identifier);

        if (-1 !== markerIndex) prompts.collection[markerIndex] = newPrompt;
        else prompts.add(newPrompt);
    });

    // Apply character-specific main prompt
    const systemPrompt = prompts.get('main') ?? null;
    const isSystemPromptDisabled = promptManager.isPromptDisabledForActiveCharacter('main');
    if (systemPromptOverride && systemPrompt && systemPrompt.forbid_overrides !== true && !isSystemPromptDisabled) {
        const mainOriginalContent = systemPrompt.content;
        systemPrompt.content = systemPromptOverride;
        const mainReplacement = promptManager.preparePrompt(systemPrompt, mainOriginalContent);
        prompts.override(mainReplacement, prompts.index('main'));
    }

    // Apply character-specific jailbreak
    const jailbreakPrompt = prompts.get('jailbreak') ?? null;
    const isJailbreakPromptDisabled = promptManager.isPromptDisabledForActiveCharacter('jailbreak');
    if (
        jailbreakPromptOverride &&
        jailbreakPrompt &&
        jailbreakPrompt.forbid_overrides !== true &&
        !isJailbreakPromptDisabled
    ) {
        const jbOriginalContent = jailbreakPrompt.content;
        jailbreakPrompt.content = jailbreakPromptOverride;
        const jbReplacement = promptManager.preparePrompt(jailbreakPrompt, jbOriginalContent);
        prompts.override(jbReplacement, prompts.index('jailbreak'));
    }

    return prompts;
}

/**
 * Build provider messages, consuming the newest-first history in place.
 * Inspect before squashing and count after listeners have had a chance to edit the chat.
 *
 * @param {Object} content - System prompts, injections and chat history
 * @param {string} content.charDescription - Description of the character.
 * @param {string} content.charPersonality - Description of the character's personality.
 * @param {string} content.scenario - The scenario or context of the dialogue.
 * @param {string} content.worldInfoBefore - The world info to be added before the main conversation.
 * @param {string} content.worldInfoAfter - The world info to be added after the main conversation.
 * @param {string} content.bias - The bias to be added in the conversation.
 * @param {string} content.type - The type of the chat, can be 'impersonate'.
 * @param {string | undefined} content.quietPrompt - The quiet prompt to be used in the conversation.
 * @param {string | null | undefined} content.quietImage - Image prompt for extensions
 * @param {string} content.cyclePrompt - The last prompt used for chat message continuation.
 * @param {string} content.systemPromptOverride - The system prompt override.
 * @param {string} content.jailbreakPromptOverride - The jailbreak prompt override.
 * @param {ExtensionPrompts} content.extensionPrompts - Additional prompts keyed by extension.
 * @param {HistoryMessage[]} content.messages - An array of messages to be used as chat history.
 * @param {ExampleMessage[][]} content.messageExamples - Blocks of example messages.
 * @param {boolean} dryRun - Whether to calculate a preview.
 * @param {CompletionInputs} inputs Live settings, prompt order, message constructors and generation callbacks.
 * @returns {Promise<[ReturnType<ChatCompletion['getChat']>, Record<string, number>] | [null, false]>} Prepared chat and counts by prompt.
 */
export async function buildChatCompletion(
    {
        charDescription,
        charPersonality,
        scenario,
        worldInfoBefore,
        worldInfoAfter,
        bias,
        type,
        quietPrompt,
        quietImage,
        extensionPrompts,
        cyclePrompt,
        systemPromptOverride,
        jailbreakPromptOverride,
        messages,
        messageExamples,
    },
    dryRun,
    inputs,
) {
    const { promptManager, settings, powerUser, messageTypes } = inputs;
    // Without a character selected, there is no way to accurately calculate tokens
    if (!promptManager.activeCharacter && dryRun) return [null, false];

    const chatCompletion = new messageTypes.ChatCompletion();
    if (powerUser.console_log_prompts) chatCompletion.enableLogging();

    const userSettings = promptManager.serviceSettings;
    chatCompletion.setTokenBudget(userSettings.openai_max_context, userSettings.openai_max_tokens);

    try {
        // Merge markers and ordered user prompts with system prompts
        const prompts = await preparePromptsForChatCompletion(inputs, {
            scenario,
            charPersonality,
            worldInfoBefore,
            worldInfoAfter,
            charDescription,
            quietPrompt,
            bias,
            extensionPrompts,
            systemPromptOverride,
            jailbreakPromptOverride,
            type,
        });

        // Fill the chat completion with as much context as the budget allows
        await populateChatCompletion(inputs, prompts, chatCompletion, {
            bias,
            quietPrompt,
            quietImage,
            type,
            cyclePrompt,
            messages,
            messageExamples,
        });
    } catch (error) {
        inputs.onError(error, chatCompletion, dryRun);
        if (!dryRun) throw error;
    } finally {
        // Pass chat completion to prompt manager for inspection
        promptManager.setChatCompletion(chatCompletion);

        if (settings.squash_system_messages && dryRun == false) {
            chatCompletion.squashSystemMessages();
        }

        // All information is up-to-date, render.
        if (false === dryRun) inputs.render();
    }

    const chat = chatCompletion.getChat();

    const eventData = { chat, dryRun };
    await inputs.onPromptReady(eventData);

    inputs.setMessageCount(
        chat.filter((x) => !x?.tool_calls && ['user', 'assistant', 'tool'].includes(x?.role)).length || 0,
    );

    return [chat, promptManager.tokenCounts];
}

/**
 * @param {ExtensionPrompts} promptsById
 * @param {(text: string) => string} substituteParams
 * @param {number} position
 * @param {number} [depth]
 * @param {string} [separator]
 * @param {number} [role]
 * @param {boolean} [wrap]
 */
export async function joinExtensionPrompts(
    promptsById,
    substituteParams,
    position,
    depth,
    separator = '\n',
    role,
    wrap = true,
) {
    const candidates = Object.keys(promptsById)
        .sort()
        .map((x) => promptsById[x])
        .filter((x) => x.position == position && x.value)
        .filter((x) => depth === undefined || x.depth === undefined || x.depth === depth)
        .filter((x) => role === undefined || x.role === undefined || x.role === role);
    const passes = await Promise.all(
        candidates.map((prompt) => typeof prompt.filter !== 'function' || prompt.filter()),
    );
    const prompts = candidates.filter((_, index) => passes[index]);

    let values = prompts.map((x) => x.value.trim()).join(separator);
    if (wrap && values.length && !values.startsWith(separator)) {
        values = separator + values;
    }
    if (wrap && values.length && !values.endsWith(separator)) {
        values = values + separator;
    }
    if (values.length) {
        values = substituteParams(values);
    }
    return values;
}
