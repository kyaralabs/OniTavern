import crypto from 'node:crypto';
import { getConfigValue, tryParse } from './util.ts';

const PROMPT_PLACEHOLDER = getConfigValue('promptPlaceholder', "Let's get started.");

const REASONING_EFFORT = {
    auto: 'auto',
    low: 'low',
    medium: 'medium',
    high: 'high',
    min: 'min',
    max: 'max',
};

export const PROMPT_PROCESSING_TYPE = {
    NONE: '',
    /** @deprecated Use MERGE instead. */
    CLAUDE: 'claude',
    MERGE: 'merge',
    MERGE_TOOLS: 'merge_tools',
    SEMI: 'semi',
    SEMI_TOOLS: 'semi_tools',
    STRICT: 'strict',
    STRICT_TOOLS: 'strict_tools',
    SINGLE: 'single',
};

// 'auto' is intentionally unmapped
const GEMINI_MEDIA_RESOLUTION: Record<string, string> = {
    low: 'media_resolution_low',
    high: 'media_resolution_high',
};

const enableThoughtSignatures = getConfigValue('gemini.thoughtSignatures', true, 'boolean');

type PromptNames = {
    /** Character name */
    charName: string;
    /** User name */
    userName: string;
    /** Group member names */
    groupNames: string[];
    /** Check if a message starts with a group name */
    startsWithGroupName(message: string): boolean;
};

type CacheControl = { type: string; ttl?: string };
type MediaUrl = { url: string; detail?: string };
type ToolCall = {
    id: string;
    function: { name: string; arguments?: unknown };
    signature?: string;
};
type ReasoningDetail = {
    index: number;
    id: string;
    type: 'reasoning.encrypted';
    data: string;
    format: string;
};

type ContentPart = {
    type: string;
    text?: string;
    cache_control?: CacheControl;
    image_url?: MediaUrl;
    video_url?: MediaUrl;
    audio_url?: MediaUrl;
    input_audio?: { format: string; data: string };
};

type Message<Content = string | ContentPart[], Call = Partial<ToolCall>> = {
    role: string;
    content: Content;
    name?: string;
    tool_calls?: Call[];
    tool_call_id?: string;
    signature?: string;
    reasoning_details?: ReasoningDetail[];
    reasoning_content?: string;
    cache_control?: CacheControl;
    prefix?: boolean;
    partial?: boolean;
};

// A tool call can replace the content of an assistant turn.
type ToolPrompt<Content, Call = Partial<ToolCall>> = Omit<Message<Content, Call>, 'content'> & { content?: Content };
type TextMessage = Message<string>;
type ClaudePart = ContentPart & {
    source?: { type: string; media_type?: string; data?: string };
    id?: string;
    name?: string;
    input?: unknown;
    tool_use_id?: string;
    content?: string;
};
type ClaudeMessage = Message<ClaudePart[]>;

type GoogleInputPart =
    | { type: 'text'; text: string }
    | { type: 'tool_calls'; tool_calls: ToolCall[] }
    | { type: 'tool_call_id'; tool_call_id: string; content: string }
    | { type: 'image_url'; image_url: MediaUrl }
    | { type: 'video_url'; video_url: MediaUrl }
    | { type: 'audio_url'; audio_url: MediaUrl };

type GooglePart = {
    text?: string;
    inlineData?: { mimeType: string; data: string };
    mediaResolution?: { level: string };
    functionCall?: { name: string; args: unknown };
    functionResponse?: { name: string; response: { name: string; content: string } };
    thoughtSignature?: string;
};

/** Extracts the character name, user name, and group member names from the request. */
export function getPromptNames(body: { char_name?: unknown; user_name?: unknown; group_names?: unknown }): PromptNames {
    return {
        charName: String(body.char_name || ''),
        userName: String(body.user_name || ''),
        groupNames: Array.isArray(body.group_names) ? body.group_names.map(String) : [],
        startsWithGroupName(message) {
            return this.groupNames.some((name) => message.startsWith(`${name}: `));
        },
    };
}

/** The frontend may already have prefixed an example with a group member's name. */
function prefixExample(
    message: { name?: string; content?: string | ContentPart[] | GoogleInputPart[] },
    names: PromptNames,
): string {
    // Named system examples carry plain text, even in multimodal prompts.
    const text = message.content as string;
    if (names.userName && message.name === 'example_user' && !text.startsWith(`${names.userName}: `)) {
        message.content = `${names.userName}: ${text}`;
        return message.content;
    }
    if (
        names.charName &&
        message.name === 'example_assistant' &&
        !text.startsWith(`${names.charName}: `) &&
        !names.startsWithGroupName(text)
    ) {
        message.content = `${names.charName}: ${text}`;
        return message.content;
    }
    return text;
}

/** Adds an assistant prefix to the last message. */
export function addAssistantPrefix(prompt: Message[], tools: unknown[] | undefined, property: 'prefix' | 'partial') {
    if (!prompt.length) {
        return prompt;
    }
    const hasAnyTools = (Array.isArray(tools) && tools.length > 0) || prompt.some((x) => x.role === 'tool');
    if (!hasAnyTools && prompt[prompt.length - 1].role === 'assistant') {
        prompt[prompt.length - 1][property] = true;
    }
    return prompt;
}

/**
 * Applies a post-processing step to the generated messages.
 */
export function postProcessPrompt(messages: Message[], type: string, names: PromptNames) {
    switch (type) {
        case PROMPT_PROCESSING_TYPE.MERGE:
        case PROMPT_PROCESSING_TYPE.CLAUDE:
            return mergeMessages(messages, names, { strict: false, placeholders: false, single: false, tools: false });
        case PROMPT_PROCESSING_TYPE.MERGE_TOOLS:
            return mergeMessages(messages, names, { strict: false, placeholders: false, single: false, tools: true });
        case PROMPT_PROCESSING_TYPE.SEMI:
            return mergeMessages(messages, names, { strict: true, placeholders: false, single: false, tools: false });
        case PROMPT_PROCESSING_TYPE.SEMI_TOOLS:
            return mergeMessages(messages, names, { strict: true, placeholders: false, single: false, tools: true });
        case PROMPT_PROCESSING_TYPE.STRICT:
            return mergeMessages(messages, names, { strict: true, placeholders: true, single: false, tools: false });
        case PROMPT_PROCESSING_TYPE.STRICT_TOOLS:
            return mergeMessages(messages, names, { strict: true, placeholders: true, single: false, tools: true });
        case PROMPT_PROCESSING_TYPE.SINGLE:
            return mergeMessages(messages, names, { strict: true, placeholders: false, single: true, tools: false });
        default:
            return messages;
    }
}

/** Convert ChatML objects into working with Anthropic's new Messaging API. */
export function convertClaudeMessages(
    messages: Message<string | ClaudePart[], ToolCall>[],
    prefillString: string,
    useSysPrompt: boolean,
    useTools: boolean,
    names: PromptNames,
) {
    const systemPrompt: ClaudePart[] = [];
    if (useSysPrompt) {
        // Collect all the system messages up until the first instance of a non-system message, and then remove them from the messages array.
        let i;
        for (i = 0; i < messages.length; i++) {
            if (messages[i].role !== 'system') {
                break;
            }
            systemPrompt.push({ type: 'text', text: prefixExample(messages[i], names) });
        }

        messages.splice(0, i);

        // A prompt with only system messages still needs a user turn.
        if (messages.length === 0) {
            messages.unshift({
                role: 'user',
                content: PROMPT_PLACEHOLDER,
            });
        }
    }

    // Remaining system messages become user turns.
    const parse = (str: unknown): unknown => (typeof str === 'string' ? JSON.parse(str) : str);
    messages.forEach((message) => {
        if (message.role === 'assistant' && message.tool_calls) {
            message.content = message.tool_calls.map((tc) => ({
                type: 'tool_use',
                id: tc.id,
                name: tc.function.name,
                input: parse(tc.function.arguments),
            }));
        }

        if (message.role === 'tool') {
            message.role = 'user';
            message.content = [
                {
                    type: 'tool_result',
                    tool_use_id: message.tool_call_id,
                    content: message.content as string,
                },
            ];
        }

        if (message.role === 'system') {
            prefixExample(message, names);
            message.role = 'user';

            // Delete name here so it doesn't get added later
            delete message.name;
        }

        // Normalize text and multimodal content into arrays of Claude blocks.
        if (typeof message.content === 'string') {
            // Take care of name properties since claude messages don't support them
            if (message.name) {
                message.content = `${message.name}: ${message.content}`;
            }

            message.content = [{ type: 'text', text: message.content }];
        } else if (Array.isArray(message.content)) {
            message.content = message.content.map((content) => {
                if (content.type === 'image_url') {
                    const imageEntry = content?.image_url;
                    const imageData = imageEntry?.url;
                    const mimeType = imageData?.split(';')?.[0].split(':')?.[1];
                    const base64Data = imageData?.split(',')?.[1];

                    return {
                        type: 'image',
                        source: {
                            type: 'base64',
                            media_type: mimeType,
                            data: base64Data,
                        },
                    };
                }

                if (content.type === 'text') {
                    if (message.name) {
                        content.text = `${message.name}: ${content.text}`;
                    }

                    // If the text is empty, replace it with a zero-width space
                    return { type: 'text', text: content.text || '\u200b' };
                }

                return content;
            });
        }

        // Remove offending properties
        delete message.name;
        delete message.tool_calls;
        delete message.tool_call_id;
    });

    // The in-place normalization above leaves only arrays of blocks.
    const turns = messages as ClaudeMessage[];
    // Images in assistant messages should be moved to the next user message
    for (let i = 0; i < turns.length; i++) {
        if (turns[i].role === 'assistant' && turns[i].content.some((c) => c.type === 'image')) {
            // Find the next user message
            let j = i + 1;
            while (j < turns.length && turns[j].role !== 'user') {
                j++;
            }

            // Move the images
            if (j >= turns.length) {
                // If there is no user message after the assistant message, add a new one
                turns.splice(i + 1, 0, { role: 'user', content: [] });
            }

            turns[j].content.push(...turns[i].content.filter((c) => c.type === 'image'));
            turns[i].content = turns[i].content.filter((c) => c.type !== 'image');
        }
    }

    // The last turn should come from the user unless we explicitly prefill an assistant reply.
    if (prefillString) {
        turns.push({
            role: 'assistant',
            // Trailing whitespace is not allowed in a prefill.
            content: [{ type: 'text', text: prefillString.trimEnd() }],
        });
    }

    // Claude requires alternating user and assistant turns. Merge adjacent blocks of the same role.
    const mergedMessages: ClaudeMessage[] = [];
    turns.forEach((message) => {
        if (mergedMessages.length > 0 && mergedMessages[mergedMessages.length - 1].role === message.role) {
            mergedMessages[mergedMessages.length - 1].content.push(...message.content);
        } else {
            mergedMessages.push(message);
        }
    });

    if (!useTools) {
        mergedMessages.forEach((message) => {
            message.content.forEach((content) => {
                if (content.type === 'tool_use') {
                    content.type = 'text';
                    content.text = JSON.stringify(content.input);
                    delete content.id;
                    delete content.name;
                    delete content.input;
                }
                if (content.type === 'tool_result') {
                    content.type = 'text';
                    content.text = content.content;
                    delete content.tool_use_id;
                    delete content.content;
                }
            });
        });
    }

    return { messages: mergedMessages, systemPrompt };
}

/** Convert a prompt from the ChatML objects to the format used by Cohere. */
export function convertCohereMessages(messages: ToolPrompt<string>[], names: PromptNames) {
    if (messages.length === 0) {
        messages.unshift({
            role: 'user',
            content: PROMPT_PLACEHOLDER,
        });
    }

    messages.forEach((msg, index) => {
        // Tool calls require an assistant primer
        if (Array.isArray(msg.tool_calls)) {
            if (index > 0 && messages[index - 1].role === 'assistant') {
                msg.content = messages[index - 1].content;
                messages.splice(index - 1, 1);
            } else {
                msg.content = `I'm going to call a tool for that: ${msg.tool_calls.map((tc) => tc?.function?.name).join(', ')}`;
            }
        }
        // Cohere needs speaker names in the message text.
        if (msg.name) {
            if (msg.role === 'system') prefixExample(msg, names);
            if (msg.role !== 'system' && !(msg.content as string).startsWith(`${msg.name}: `)) {
                msg.content = `${msg.name}: ${msg.content}`;
            }
            delete msg.name;
        }
    });

    return { chatHistory: messages };
}

/** Convert a prompt from the ChatML objects to the format used by Google MakerSuite models. */
export function convertGooglePrompt(
    messages: ToolPrompt<string | GoogleInputPart[], ToolCall>[],
    model: string,
    useSysPrompt: boolean,
    names: PromptNames,
) {
    const sysPrompt: string[] = [];

    if (useSysPrompt) {
        while (messages.length > 1 && messages[0].role === 'system') {
            sysPrompt.push(prefixExample(messages[0], names));
            messages.shift();
        }
    }

    const system_instruction = { parts: sysPrompt.map((text) => ({ text })) };
    const toolNameMap: Record<string, string> = {};

    // https://ai.google.dev/gemini-api/docs/latest-model#prefilled-model-turn-validation
    const noPrefillModel = /gemini-3\.[67]-flash|gemini-3\.5-flash-lite/.test(model);

    const contents: { role: string; parts: GooglePart[] }[] = [];
    messages.forEach((message, index) => {
        // fix the roles
        if (message.role === 'system' || message.role === 'tool') {
            message.role = 'user';
        } else if (message.role === 'assistant') {
            // A trailing model turn is a prefill, which is rejected by the newest models
            message.role = noPrefillModel && index === messages.length - 1 ? 'user' : 'model';
        }

        // Convert the content to an array of parts
        if (!Array.isArray(message.content)) {
            if (Array.isArray(message.tool_calls) && message.tool_calls.length > 0) {
                message.content = [{ type: 'tool_calls', tool_calls: message.tool_calls }];
            } else if (typeof message.tool_call_id === 'string' && message.tool_call_id.length > 0) {
                message.content = [
                    {
                        type: 'tool_call_id',
                        tool_call_id: message.tool_call_id,
                        content: String(message.content ?? ''),
                    },
                ];
            } else {
                message.content = [{ type: 'text', text: String(message.content ?? '') }];
            }
        }

        // Gemini carries speaker names in text parts.
        if (message.name) {
            message.content.forEach((part) => {
                if (part.type !== 'text') {
                    return;
                }
                if (message.name === 'example_user') {
                    if (names.userName && !part.text.startsWith(`${names.userName}: `)) {
                        part.text = `${names.userName}: ${part.text}`;
                    }
                } else if (message.name === 'example_assistant') {
                    if (
                        names.charName &&
                        !part.text.startsWith(`${names.charName}: `) &&
                        !names.startsWithGroupName(part.text)
                    ) {
                        part.text = `${names.charName}: ${part.text}`;
                    }
                } else {
                    if (!part.text.startsWith(`${message.name}: `)) {
                        part.text = `${message.name}: ${part.text}`;
                    }
                }
            });

            delete message.name;
        }

        const parts: GooglePart[] = [];
        message.content.forEach((part) => {
            const addDataUrlPart = (url: string | undefined, defaultMimeType: string, detail?: string) => {
                if (url && url.startsWith('data:')) {
                    const [header, base64Data] = url.split(',');
                    const mimeType = header.match(/data:([^;]+)/)?.[1] || defaultMimeType;
                    const mediaResolution = detail && GEMINI_MEDIA_RESOLUTION[detail];

                    const part: GooglePart = {
                        inlineData: {
                            mimeType: mimeType,
                            data: base64Data,
                        },
                    };

                    // https://ai.google.dev/gemini-api/docs/gemini-3#media_resolution
                    if (/gemini-3/.test(model) && mediaResolution) {
                        part.mediaResolution = {
                            level: mediaResolution,
                        };
                    }

                    parts.push(part);
                }
            };

            if (part.type === 'text') {
                parts.push({ text: part.text });
            } else if (part.type === 'tool_call_id') {
                const name = toolNameMap[part.tool_call_id] ?? 'unknown';
                parts.push({
                    functionResponse: {
                        name: name,
                        response: { name: name, content: part.content },
                    },
                });
            } else if (part.type === 'tool_calls') {
                part.tool_calls.forEach((toolCall) => {
                    parts.push({
                        functionCall: {
                            name: toolCall.function.name,
                            args: tryParse(toolCall.function.arguments) ?? toolCall.function.arguments,
                        },
                        ...(toolCall.signature ? { thoughtSignature: toolCall.signature } : {}),
                    });

                    toolNameMap[toolCall.id] = toolCall.function.name;
                });
            } else if (part.type === 'image_url') {
                const imageUrl = part.image_url?.url;
                const detail = part.image_url?.detail;
                addDataUrlPart(imageUrl, 'image/png', detail);
            } else if (part.type === 'video_url') {
                const videoUrl = part.video_url?.url;
                const detail = part.video_url?.detail;
                addDataUrlPart(videoUrl, 'video/mp4', detail);
            } else if (part.type === 'audio_url') {
                const audioUrl = part.audio_url?.url;
                addDataUrlPart(audioUrl, 'audio/mpeg');
            }
        });

        // https://ai.google.dev/gemini-api/docs/gemini-3#migrating_from_other_models
        // Inject stored thought signatures, or fall back to bypass magic for Gemini 3
        if (/gemini-3/.test(model) || /gemini-2\.5/.test(model)) {
            const skipSignatureMagic = 'skip_thought_signature_validator';
            const textSignature = message.signature;

            parts.forEach((part) => {
                if (enableThoughtSignatures && textSignature && typeof part.text === 'string') {
                    part.thoughtSignature = textSignature;
                } else if (/gemini-3/.test(model)) {
                    // Gemini 3: Fall back to bypass magic for function calls (mandatory) and images
                    if (part.functionCall && !part.thoughtSignature) {
                        part.thoughtSignature = skipSignatureMagic;
                    }
                    if (/-image/.test(model) && message.role === 'model') {
                        if (typeof part.text === 'string' || part.inlineData) {
                            part.thoughtSignature = skipSignatureMagic;
                        }
                    }
                }
                // Gemini 2.5 without stored signatures: signatures are optional, no bypass needed
            });
        }

        // merge consecutive messages with the same role
        if (index > 0 && message.role === contents[contents.length - 1].role) {
            parts.forEach((part) => {
                if (part.text) {
                    const textPart = contents[contents.length - 1].parts.find((p) => typeof p.text === 'string');
                    if (textPart) {
                        textPart.text += '\n\n' + part.text;
                    } else {
                        contents[contents.length - 1].parts.push(part);
                    }
                }
                if (
                    part.inlineData ||
                    part.functionCall ||
                    part.functionResponse ||
                    part.thoughtSignature ||
                    part.mediaResolution
                ) {
                    contents[contents.length - 1].parts.push(part);
                }
            });
        } else {
            contents.push({
                role: message.role,
                parts: parts,
            });
        }
    });

    return { contents: contents, system_instruction: system_instruction };
}

/** Convert AI21 prompt. Classic: system message squash, user/assistant message merge. */
export function convertAI21Messages(messages: TextMessage[] | string, names: PromptNames): TextMessage[] {
    if (!Array.isArray(messages)) {
        return [];
    }

    // Collect all the system messages up until the first instance of a non-system message, and then remove them from the messages array.
    let i,
        systemPrompt = '';

    for (i = 0; i < messages.length; i++) {
        if (messages[i].role !== 'system') {
            break;
        }
        prefixExample(messages[i], names);
        systemPrompt += `${messages[i].content}\n\n`;
    }

    messages.splice(0, i);

    // Prevent erroring out if the messages array is empty.
    if (messages.length === 0) {
        messages.unshift({
            role: 'user',
            content: PROMPT_PLACEHOLDER,
        });
    }

    if (systemPrompt) {
        messages.unshift({
            role: 'system',
            content: systemPrompt.trim(),
        });
    }

    // Doesn't support completion names, so prepend if not already done by the frontend (e.g. for group chats).
    messages.forEach((msg) => {
        if ('name' in msg) {
            if (msg.role !== 'system' && !msg.content.startsWith(`${msg.name}: `)) {
                msg.content = `${msg.name}: ${msg.content}`;
            }
            delete msg.name;
        }
    });

    // AI21 expects alternating turns.
    const mergedMessages: TextMessage[] = [];
    messages.forEach((message) => {
        if (mergedMessages.length > 0 && mergedMessages[mergedMessages.length - 1].role === message.role) {
            mergedMessages[mergedMessages.length - 1].content += '\n\n' + message.content;
        } else {
            mergedMessages.push(message);
        }
    });

    return mergedMessages;
}

/** Convert a prompt from the ChatML objects to the format used by MistralAI. */
export function convertMistralMessages(messages: Message<string, ToolCall>[], names: PromptNames): TextMessage[] {
    if (!Array.isArray(messages)) {
        return [];
    }

    // Make the last assistant message a prefill
    const prefixEnabled = getConfigValue('mistral.enablePrefix', false, 'boolean');
    const lastMsg = messages[messages.length - 1];
    if (prefixEnabled && lastMsg?.role === 'assistant') {
        lastMsg.prefix = true;
    }

    const sanitizeToolId = (id: string) => crypto.createHash('sha512').update(id).digest('hex').slice(0, 9);

    // Doesn't support completion names, so prepend if not already done by the frontend (e.g. for group chats).
    messages.forEach((msg) => {
        if (Array.isArray(msg.tool_calls)) {
            msg.tool_calls.forEach((tool) => {
                tool.id = sanitizeToolId(tool.id);
            });
        }
        if (msg.tool_call_id !== undefined && msg.role === 'tool') {
            msg.tool_call_id = sanitizeToolId(msg.tool_call_id);
        }
        if (msg.role === 'system' && (msg.name === 'example_assistant' || msg.name === 'example_user')) {
            prefixExample(msg, names);
            delete msg.name;
        }

        if (msg.name && msg.role !== 'system' && !msg.content.startsWith(`${msg.name}: `)) {
            msg.content = `${msg.name}: ${msg.content}`;
            delete msg.name;
        }
    });

    // If a user turn immediately follows a tool call, append it to the last user message.
    const fixToolMessages = () => {
        let rerun = true;
        while (rerun) {
            rerun = false;
            messages.forEach((message, i) => {
                if (i === messages.length - 1) {
                    return;
                }
                if (message.role === 'tool' && messages[i + 1].role === 'user') {
                    const lastUserMessage = messages.slice(0, i).findLastIndex((m) => m.role === 'user' && m.content);
                    if (lastUserMessage !== -1) {
                        messages[lastUserMessage].content += '\n\n' + messages[i + 1].content;
                        messages.splice(i + 1, 1);
                        rerun = true;
                    }
                }
            });
        }
    };
    fixToolMessages();

    // If system role message immediately follows an assistant message, change its role to user
    for (let i = 0; i < messages.length - 1; i++) {
        if (messages[i].role === 'assistant' && messages[i + 1].role === 'system') {
            messages[i + 1].role = 'user';
        }
    }

    return messages;
}

/** Convert a prompt from the messages objects to the format used by xAI. */
export function convertXAIMessages(messages: TextMessage[], names: PromptNames): TextMessage[] {
    if (!Array.isArray(messages)) {
        return [];
    }

    messages.forEach((msg) => {
        if (!msg.name || msg.role === 'user') {
            return;
        }

        const needsCharName =
            names.charName && !msg.content.startsWith(`${names.charName}: `) && !names.startsWithGroupName(msg.content);
        const needsUserName = names.userName && !msg.content.startsWith(`${names.userName}: `);
        if (
            needsCharName &&
            (msg.role === 'assistant' || (msg.role === 'system' && msg.name === 'example_assistant'))
        ) {
            msg.content = `${names.charName}: ${msg.content}`;
        } else if (needsUserName && msg.role === 'system' && msg.name === 'example_user') {
            msg.content = `${names.userName}: ${msg.content}`;
        }
        delete msg.name;
    });

    return messages;
}

/** Merge messages with the same consecutive role, removing names if they exist. */
export function mergeMessages(
    messages: Message[],
    names: PromptNames,
    {
        strict = false,
        placeholders = false,
        single = false,
        tools = false,
    }: {
        /** Enable strict mode: only allow one system message at the start, force user first message */
        strict?: boolean;
        /** Add user placeholders to the messages in strict mode */
        placeholders?: boolean;
        /** Force every role to be user, merging all messages into one */
        single?: boolean;
        /** Allow tool calls in the prompt. If false, tool call messages are removed. */
        tools?: boolean;
    } = {},
): Message[] {
    const mergedMessages: Message[] = [];
    const contentTokens = new Map<string, ContentPart>();

    // Remove names from the messages
    messages.forEach((message) => {
        if (!message.content) {
            message.content = '';
        }
        // Flatten contents and replace image URLs with random tokens
        if (Array.isArray(message.content)) {
            const text = message.content
                .map((content) => {
                    if (content.type === 'text') {
                        return content.text;
                    }
                    // Could be extended with other non-text types
                    if (['image_url', 'video_url', 'audio_url'].includes(content.type)) {
                        const token = crypto.randomBytes(32).toString('base64');
                        contentTokens.set(token, content);
                        return token;
                    }
                    return '';
                })
                .join('\n\n');
            message.content = text;
        }
        if (message.role === 'system') prefixExample(message, names);
        if (message.name && message.role !== 'system') {
            if (!message.content.startsWith(`${message.name}: `)) {
                message.content = `${message.name}: ${message.content}`;
            }
        }
        if (message.role === 'tool' && !tools) {
            message.role = 'user';
        }
        if (single) {
            if (message.role === 'assistant') {
                if (
                    names.charName &&
                    !message.content.startsWith(`${names.charName}: `) &&
                    !names.startsWithGroupName(message.content)
                ) {
                    message.content = `${names.charName}: ${message.content}`;
                }
            }
            if (message.role === 'user') {
                if (names.userName && !message.content.startsWith(`${names.userName}: `)) {
                    message.content = `${names.userName}: ${message.content}`;
                }
            }

            message.role = 'user';
        }
        delete message.name;
        if (!tools) {
            delete message.tool_calls;
            delete message.tool_call_id;
        }
    });

    // Squash consecutive messages with the same role
    messages.forEach((message) => {
        if (
            mergedMessages.length > 0 &&
            mergedMessages[mergedMessages.length - 1].role === message.role &&
            message.content &&
            message.role !== 'tool'
        ) {
            mergedMessages[mergedMessages.length - 1].content += '\n\n' + message.content;
        } else {
            mergedMessages.push(message);
        }
    });

    // Prevent erroring out if the mergedMessages array is empty.
    if (mergedMessages.length === 0) {
        mergedMessages.unshift({
            role: 'user',
            content: PROMPT_PLACEHOLDER,
        });
    }

    // Check for content tokens and replace them with the actual content objects
    if (contentTokens.size > 0) {
        mergedMessages.forEach((message) => {
            const text = message.content;
            if (Array.isArray(text)) return;
            const hasValidToken = Array.from(contentTokens.keys()).some((token) => text.includes(token));

            if (hasValidToken) {
                const splitContent = text.split('\n\n');
                const mergedContent: ContentPart[] = [];

                splitContent.forEach((content) => {
                    const media = contentTokens.get(content);
                    if (media) {
                        mergedContent.push(media);
                    } else {
                        if (mergedContent.length > 0 && mergedContent[mergedContent.length - 1].type === 'text') {
                            mergedContent[mergedContent.length - 1].text += `\n\n${content}`;
                        } else {
                            mergedContent.push({ type: 'text', text: content });
                        }
                    }
                });

                message.content = mergedContent;
            }
        });
    }

    if (strict) {
        for (let i = 0; i < mergedMessages.length; i++) {
            // Force mid-prompt system messages to be user messages
            if (i > 0 && mergedMessages[i].role === 'system') {
                mergedMessages[i].role = 'user';
            }
        }
        if (mergedMessages.length && placeholders) {
            if (
                mergedMessages[0].role === 'system' &&
                (mergedMessages.length === 1 || mergedMessages[1].role !== 'user')
            ) {
                mergedMessages.splice(1, 0, { role: 'user', content: PROMPT_PLACEHOLDER });
            } else if (mergedMessages[0].role !== 'system' && mergedMessages[0].role !== 'user') {
                mergedMessages.unshift({ role: 'user', content: PROMPT_PLACEHOLDER });
            }
        }
        return mergeMessages(mergedMessages, names, { strict: false, placeholders, single: false, tools });
    }

    return mergedMessages;
}

/** Convert a prompt from the ChatML objects to the format used by Text Completion API. */
export function convertTextCompletionPrompt(messages: Message[] | string): string {
    if (typeof messages === 'string') {
        return messages;
    }

    const messageStrings = messages.map((message) => {
        const speaker =
            message.role === 'system' ? (message.name === undefined ? 'System' : message.name) : message.role;
        return speaker + ': ' + message.content;
    });
    return messageStrings.join('\n') + '\nassistant:';
}

/** Add cache_control to Claude messages at the requested depth. Directly modifies the messages array. */
export function cachingAtDepthForClaude(messages: ClaudeMessage[], cachingAtDepth: number, ttl: string) {
    let passedThePrefill = false;
    let depth = 0;
    let previousRoleName = '';

    for (let i = messages.length - 1; i >= 0; i--) {
        if (!passedThePrefill && messages[i].role === 'assistant') {
            continue;
        }

        passedThePrefill = true;

        if (messages[i].role !== previousRoleName) {
            if (depth === cachingAtDepth || depth === cachingAtDepth + 2) {
                const content = messages[i].content;
                content[content.length - 1].cache_control = { type: 'ephemeral', ttl };
            }

            if (depth === cachingAtDepth + 2) {
                break;
            }

            depth += 1;
            previousRoleName = messages[i].role;
        }
    }
}

/**
 * Append cache_control headers to an OpenRouter request at depth. Directly modifies the
 * messages array.
 */
export function cachingAtDepthForOpenRouterClaude(messages: Message[], cachingAtDepth: number, ttl: string) {
    // Skip the assistant prefill when counting turns.
    let passedThePrefill = false;
    //depth here is the number of message role switches
    let depth = 0;
    let previousRoleName = '';
    for (let i = messages.length - 1; i >= 0; i--) {
        if (!passedThePrefill && messages[i].role === 'assistant') {
            continue;
        }

        passedThePrefill = true;

        // Skip system messages so they don't affect depth counting or receive cache breakpoints
        if (messages[i].role === 'system') {
            continue;
        }

        if (messages[i].role !== previousRoleName) {
            if (depth === cachingAtDepth || depth === cachingAtDepth + 2) {
                const content = messages[i].content;
                if (typeof content === 'string') {
                    messages[i].content = [
                        {
                            type: 'text',
                            text: content,
                            cache_control: { type: 'ephemeral', ttl },
                        },
                    ];
                } else if (content?.length > 0) {
                    const contentPartCount = content.length;
                    content[contentPartCount - 1].cache_control = {
                        type: 'ephemeral',
                        ttl,
                    };
                }
            }

            if (depth === cachingAtDepth + 2) {
                break;
            }

            depth += 1;
            previousRoleName = messages[i].role;
        }
    }
}

/** Adds cache_control to the system prompt for OpenRouter requests. */
export function cachingSystemPromptForOpenRouter(messages: Message[], ttl?: string) {
    if (!Array.isArray(messages) || messages.length === 0) {
        return;
    }

    // Find the first system message
    const systemMessage = messages.find((msg) => msg.role === 'system');
    if (!systemMessage) {
        return;
    }

    // Check if it already has cache_control (at message level)
    if (systemMessage.cache_control) {
        return;
    }

    const cacheControl = ttl ? { type: 'ephemeral', ttl } : { type: 'ephemeral' };

    if (Array.isArray(systemMessage.content)) {
        const hasExistingCacheControl = systemMessage.content.some((part) => part?.cache_control);
        if (hasExistingCacheControl) {
            return;
        }

        for (let i = systemMessage.content.length - 1; i >= 0; i--) {
            if (systemMessage.content[i]?.type === 'text') {
                systemMessage.content[i].cache_control = cacheControl;
                return;
            }
        }
    } else if (typeof systemMessage.content === 'string') {
        systemMessage.content = [
            {
                type: 'text',
                text: systemMessage.content,
                cache_control: cacheControl,
            },
        ];
    }
}

/**
 * Calculate the Claude budget tokens for a given reasoning effort.
 * Returns a string effort level for adaptive thinking (Opus 4.6+), a number for traditional thinking, or null for auto.
 * @param isAdaptiveModel If the model supports adaptive thinking (Opus 4.6+)
 */
export function calculateClaudeBudgetTokens(
    maxTokens: number,
    reasoningEffort: string,
    stream: boolean,
    isAdaptiveModel: boolean,
): number | string | null {
    // Adaptive thinking for Opus 4.6+: return effort string (like Gemini 3)
    if (isAdaptiveModel) {
        switch (reasoningEffort) {
            case REASONING_EFFORT.auto:
                return null;
            case REASONING_EFFORT.min:
                return 'low';
            case REASONING_EFFORT.low:
                return 'low';
            case REASONING_EFFORT.medium:
                return 'medium';
            case REASONING_EFFORT.high:
                return 'high';
            case REASONING_EFFORT.max:
                return 'max';
        }
        return null;
    }

    let budgetTokens = 0;

    switch (reasoningEffort) {
        case REASONING_EFFORT.auto:
            return null;
        case REASONING_EFFORT.min:
            budgetTokens = 1024;
            break;
        case REASONING_EFFORT.low:
            budgetTokens = Math.floor(maxTokens * 0.1);
            break;
        case REASONING_EFFORT.medium:
            budgetTokens = Math.floor(maxTokens * 0.25);
            break;
        case REASONING_EFFORT.high:
            budgetTokens = Math.floor(maxTokens * 0.5);
            break;
        case REASONING_EFFORT.max:
            budgetTokens = Math.floor(maxTokens * 0.95);
            break;
    }

    budgetTokens = Math.max(budgetTokens, 1024);

    if (!stream) {
        budgetTokens = Math.min(budgetTokens, 21333);
    }

    return budgetTokens;
}

/** Calculate the Google budget tokens for a given reasoning effort. */
export function calculateGoogleBudgetTokens(
    maxTokens: number,
    reasoningEffort: string,
    model: string,
): number | string | null {
    function getFlashBudget() {
        let budgetTokens = 0;

        switch (reasoningEffort) {
            case REASONING_EFFORT.auto:
                return -1;
            case REASONING_EFFORT.min:
                return 0;
            case REASONING_EFFORT.low:
                budgetTokens = Math.floor(maxTokens * 0.1);
                break;
            case REASONING_EFFORT.medium:
                budgetTokens = Math.floor(maxTokens * 0.25);
                break;
            case REASONING_EFFORT.high:
                budgetTokens = Math.floor(maxTokens * 0.5);
                break;
            case REASONING_EFFORT.max:
                budgetTokens = maxTokens;
                break;
        }

        budgetTokens = Math.min(budgetTokens, 24576);

        return budgetTokens;
    }

    function getFlashLiteBudget() {
        let budgetTokens = 0;

        switch (reasoningEffort) {
            case REASONING_EFFORT.auto:
                return -1;
            case REASONING_EFFORT.min:
                return 0;
            case REASONING_EFFORT.low:
                budgetTokens = Math.floor(maxTokens * 0.1);
                break;
            case REASONING_EFFORT.medium:
                budgetTokens = Math.floor(maxTokens * 0.25);
                break;
            case REASONING_EFFORT.high:
                budgetTokens = Math.floor(maxTokens * 0.5);
                break;
            case REASONING_EFFORT.max:
                budgetTokens = maxTokens;
                break;
        }

        budgetTokens = Math.max(Math.min(budgetTokens, 24576), 512);

        return budgetTokens;
    }

    function getProBudget() {
        let budgetTokens = 0;

        switch (reasoningEffort) {
            case REASONING_EFFORT.auto:
                return -1;
            case REASONING_EFFORT.min:
                budgetTokens = 128;
                break;
            case REASONING_EFFORT.low:
                budgetTokens = Math.floor(maxTokens * 0.1);
                break;
            case REASONING_EFFORT.medium:
                budgetTokens = Math.floor(maxTokens * 0.25);
                break;
            case REASONING_EFFORT.high:
                budgetTokens = Math.floor(maxTokens * 0.5);
                break;
            case REASONING_EFFORT.max:
                budgetTokens = maxTokens;
                break;
        }

        budgetTokens = Math.max(Math.min(budgetTokens, 32768), 128);

        return budgetTokens;
    }

    function getGemini3FlashBudget() {
        // https://ai.google.dev/gemini-api/docs/models/gemini-3.7-flash
        const noMinimalThinking = /gemini-3\.7-flash/.test(model);
        switch (reasoningEffort) {
            case REASONING_EFFORT.auto:
                return null;
            case REASONING_EFFORT.min:
                return noMinimalThinking ? 'low' : 'minimal';
            case REASONING_EFFORT.low:
                return 'low';
            case REASONING_EFFORT.medium:
                return 'medium';
            case REASONING_EFFORT.high:
                return 'high';
            case REASONING_EFFORT.max:
                return 'high';
        }

        return null;
    }

    function getGemini3ProBudget() {
        switch (reasoningEffort) {
            case REASONING_EFFORT.auto:
                return null;
            case REASONING_EFFORT.min:
                return 'low';
            case REASONING_EFFORT.low:
                return 'low';
            case REASONING_EFFORT.medium:
                return 'low';
            case REASONING_EFFORT.high:
                return 'high';
            case REASONING_EFFORT.max:
                return 'high';
        }

        return null;
    }

    if (/gemini-3[.\d]*-pro/.test(model)) {
        return getGemini3ProBudget();
    }

    if (/gemini-3[.\d]*-flash/.test(model)) {
        return getGemini3FlashBudget();
    }

    if (/flash-lite/.test(model)) {
        return getFlashLiteBudget();
    }

    if (/flash/.test(model)) {
        return getFlashBudget();
    }

    if (/pro/.test(model)) {
        return getProBudget();
    }

    return null;
}

/** Turn audio data URLs into OpenAI-compatible input_audio parts. Video URLs pass through unchanged. */
export function embedAudio(messages: Message[] | string): void {
    if (!Array.isArray(messages)) {
        return;
    }

    for (const message of messages) {
        if (!Array.isArray(message.content)) {
            continue;
        }

        for (const contentPart of message.content) {
            if (contentPart?.type === 'audio_url' && contentPart.audio_url?.url?.startsWith('data:')) {
                const [header, base64Data] = contentPart.audio_url.url.split(',');
                const mimeType = header.match(/data:([^;]+)/)?.[1] || 'audio/mpeg';

                contentPart.type = 'input_audio';
                contentPart.input_audio = {
                    format: mimeType === 'audio/wav' ? 'wav' : 'mp3',
                    data: base64Data,
                };

                delete contentPart.audio_url;
            }
        }
    }
}

/** Adds a dummy reasoning_content field to messages with tool calls for DeepSeek reasoner. */
export function addReasoningContentToToolCalls(messages: ToolPrompt<Message['content']>[] | string): void {
    if (!Array.isArray(messages)) {
        return;
    }

    for (const message of messages) {
        if (!Array.isArray(message.tool_calls) || 'reasoning_content' in message) {
            continue;
        }

        message.reasoning_content = '';
    }
}

/** Converts reasoning signatures to OpenRouter format. */
export function addOpenRouterSignatures(messages: Message[], model: string): void {
    const getFormatForModel = () => {
        if (/google\/gemini/.test(model)) {
            return 'google-gemini-v1';
        }
        if (/anthropic\/claude/.test(model)) {
            return 'anthropic-claude-v1';
        }
        if (/openai\/gpt/.test(model)) {
            return 'openai-responses-v1';
        }
        if (/x-ai\/grok/.test(model)) {
            return 'xai-responses-v1';
        }
        return 'unknown';
    };

    if (!Array.isArray(messages)) {
        return;
    }

    for (const message of messages) {
        const details: ReasoningDetail[] = [];
        const addDetail = (data: string, id?: string) => {
            if (data.length === 0) {
                return;
            }
            details.push({
                index: details.length,
                id: id || `signature-${details.length}`,
                type: 'reasoning.encrypted',
                data,
                format: getFormatForModel(),
            });
        };
        if (typeof message.signature === 'string') {
            if (enableThoughtSignatures) {
                addDetail(message.signature);
            }
            delete message.signature;
        }
        if (Array.isArray(message.tool_calls)) {
            message.tool_calls.forEach((toolCall) => {
                if (typeof toolCall.signature === 'string') {
                    addDetail(toolCall.signature, toolCall.id);
                    delete toolCall.signature;
                }
            });
        }
        if (details.length > 0) {
            message.reasoning_details = details;
        }
    }
}
