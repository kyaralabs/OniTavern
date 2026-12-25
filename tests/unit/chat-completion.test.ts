import { expect, test } from 'vitest';
import {
    buildChatCompletion,
    type ChatCompletionSettings,
    type CompletionInputs,
    type HistoryMessage,
} from '#shared/chat-completion.ts';
import { formatChatExamples, formatChatHistory } from '#shared/chat-completion-history.ts';
import { IGNORE_SYMBOL } from '#shared/prompt-constants.ts';
import { createChatCompletionTypes } from '#shared/chat-completion-messages.ts';
import { CompletionPrompts, type Prompt, type PromptSettings } from '#shared/chat-completion-prompts.ts';
import type { TokenMessage } from '#shared/tokenizers.ts';

type Extras = Omit<HistoryMessage, 'role' | 'content'> & Pick<TokenMessage, 'tool_calls'>;
const system = <C extends string | object[]>(content: C, extra: Extras = {}) => ({ role: 'system', content, ...extra });
const user = <C extends string | object[]>(content: C, extra: Extras = {}) => ({ role: 'user', content, ...extra });
const assistant = <C extends string | undefined>(content: C, extra: Extras = {}) => ({
    role: 'assistant',
    content,
    ...extra,
});
const main = system('Main');
const start = system('Start');
const hello = user('Hello');
const history = [hello, assistant('Older'), user('First')];
const examples = [[system('Question', { name: 'example_user' }), system('Answer', { name: 'example_assistant' })]];
const picture = 'data:image/png;base64,ABCD';
const imagePart = { type: 'image_url', image_url: { url: picture, detail: 'low' } };
const invocation = { id: 'call1', name: 'lookup', parameters: '{}', result: 'green', signature: 'token' };
const toolCall = { id: 'call1', type: 'function', function: { name: 'lookup', arguments: '{}' } };
const toolResult = { role: 'tool', content: 'green', tool_call_id: 'call1' };

function substituteParams(text = '', { original = '', lastChatMessage = '' } = {}) {
    return text
        .replace('{{original}}', original)
        .replace('{{lastChatMessage}}', lastChatMessage)
        .replace('{{char}}', 'Mira')
        .replace('{{user}}', 'Ivy');
}

type Content = Parameters<typeof buildChatCompletion>[0];
type BuildOptions = {
    order?: string[];
    disabled?: string[];
    budget?: number;
    content?: Partial<Omit<Content, 'messageExamples'>> & { messageExamples?: HistoryMessage[][] };
    prompts?: Record<string, Partial<Prompt>>;
    settings?: Partial<ChatCompletionSettings>;
    power?: CompletionInputs['powerUser'];
    group?: string | boolean;
    dryRun?: boolean;
    maxDepth?: number;
    inject?: (depth: number, role: number) => string;
    messageTokens?: CompletionInputs['messageTokens'];
    onReady?: (chat: TokenMessage[]) => Promise<void>;
};

// By default each nonempty message costs one token, plus one token for the request.
async function build(options: BuildOptions) {
    const { order = ['main', 'dialogueExamples', 'chatHistory'], disabled = [], budget = 2000, content = {} } = options;
    const settings = {
        prompts: order.map((identifier) => ({
            identifier,
            role: 'system',
            system_prompt: true,
            content: identifier === 'main' ? 'Main' : '',
            ...options.prompts?.[identifier],
        })),
        prompt_order: [
            {
                character_id: '100001',
                order: order.map((identifier) => ({ identifier, enabled: !disabled.includes(identifier) })),
            },
        ],
        openai_max_context: budget + 50,
        openai_max_tokens: 50,
        new_chat_prompt: 'Start',
        new_group_chat_prompt: 'Group',
        new_example_chat_prompt: 'Examples',
        continue_nudge_prompt: 'Continue {{lastChatMessage}}',
        group_nudge_prompt: 'Reply as {{char}}',
        impersonation_prompt: 'Reply as {{user}}',
        assistant_prefill: 'Prefill',
        wi_format: '{0}',
        chat_completion_source: 'openai',
        show_thoughts: true,
        inline_image_quality: 'low',
        ...options.settings,
    };
    const calls: (
        | 'ready'
        | 'request'
        | ['message', TokenMessage]
        | ['extension', ...Parameters<CompletionInputs['getExtensionPrompt']>]
        | ['render', number]
    )[] = [];
    let count: number | undefined;
    const messageTokens = (message: TokenMessage) => {
        calls.push(['message', message]);
        return options.messageTokens?.(message) ?? 1;
    };
    const promptParts = new WeakMap<object, { tokens: number; optional: boolean }>();
    const unexpectedMedia = () => {
        throw new Error('Inline media at low detail needs no media services');
    };
    const messageTypes = createChatCompletionTypes({
        settings,
        messageTokens,
        promptParts,
        getInputBudget: (response) => settings.openai_max_context - response,
        defaultImageQuality: 'auto',
        isDataURL: (url) => url.startsWith('data:'),
        fetchMedia: unexpectedMedia,
        getBase64Async: unexpectedMedia,
        createThumbnail: unexpectedMedia,
        getImageSizeFromDataURL: unexpectedMedia,
        getAudioDurationFromDataURL: async () => 1,
        getVideoDurationFromDataURL: async () => 1,
    });
    const promptManager = new CompletionPrompts(settings as PromptSettings, { id: 100001 }, substituteParams);
    // Construction splices and reverses the history in place.
    const input = {
        type: 'normal',
        extensionPrompts: {},
        messageExamples: [],
        ...content,
        messages: structuredClone(content.messages ?? [hello]),
    };
    const [chat, counts] = await buildChatCompletion(input as Content, options.dryRun ?? false, {
        settings: settings as ChatCompletionSettings,
        promptManager,
        messageTypes,
        // The group fixtures pass a truthy flag in place of a group ID.
        selectedGroup: options.group as CompletionInputs['selectedGroup'],
        powerUser: options.power ?? {},
        personaInPrompt: 0,
        substituteParams,
        substituteParamsExtended: substituteParams,
        stringFormat: (format, value) => format.replace('{0}', value),
        getExtensionPromptMaxDepth: () => options.maxDepth ?? 1,
        getExtensionPrompt: async (position, depth, separator, role, wrap) => {
            calls.push(['extension', position, depth, separator, role, wrap]);
            return options.inject?.(depth, role) ?? '';
        },
        isImageInliningSupported: () => true,
        isVideoInliningSupported: () => true,
        isAudioInliningSupported: () => true,
        toolManager: {
            isToolCallingSupported: () => true,
            canPerformToolCalls: () => false,
            registerFunctionToolsOpenAI: async () => {},
        },
        requestTokens: () => {
            calls.push('request');
            return 1;
        },
        messageTokens,
        onError: () => {},
        render: () => calls.push(['render', promptManager.tokenCounts.chatHistory]),
        onPromptReady: async ({ chat }) => {
            calls.push('ready');
            await options.onReady?.(chat);
        },
        setMessageCount: (value) => {
            count = value;
        },
    });
    if (counts === false) throw new Error('Expected prompt counts for the active character');
    return { chat, counts, count, calls, promptParts, overridden: promptManager.overriddenPrompts };
}

test('custom order, card overrides, disabled sections and generation triggers', async () => {
    const { chat, overridden } = await build({
        order: [
            'scenario',
            'main',
            'custom',
            'charDescription',
            'worldInfoAfter',
            'conditional',
            'chatHistory',
            'jailbreak',
            'worldInfoBefore',
        ],
        disabled: ['charDescription'],
        prompts: {
            custom: { system_prompt: false, role: 'assistant', content: 'Preamble' },
            conditional: { system_prompt: false, content: 'Hidden', injection_trigger: ['continue'] },
            jailbreak: { content: 'End' },
        },
        settings: { wi_format: '[{0}]' },
        content: {
            scenario: 'Bridge',
            charDescription: 'Hidden',
            worldInfoBefore: 'Rain',
            worldInfoAfter: 'Wind',
            systemPromptOverride: 'Card {{original}}',
            jailbreakPromptOverride: '{{original}} PHI',
        },
    });
    expect(chat).toStrictEqual([
        system('Bridge'),
        system('Card Main'),
        assistant('Preamble'),
        system('[Wind]'),
        start,
        hello,
        system('End PHI'),
        system('[Rain]'),
    ]);
    expect(overridden).toEqual(['main', 'jailbreak']);
});

test('disabled main still anchors relative extensions and rejects character overrides', async () => {
    const { chat } = await build({
        disabled: ['main'],
        content: {
            systemPromptOverride: 'Override',
            extensionPrompts: {
                '1_memory': { position: 2, role: 0, value: 'Summary' },
                '2_floating_prompt': { position: 0, role: 1, value: 'Note' },
                extra: { position: 0, role: 2, value: 'Rejected', filter: async () => false },
            },
        },
    });
    expect(chat).toStrictEqual([system('Summary'), user('Note'), start, hello]);
});

test('injections join by order and role, then reverse around history at their specified depths', async () => {
    const atDepth = { system_prompt: false, injection_position: 1, injection_depth: 1 };
    const { chat } = await build({
        order: ['main', 'early', 'lower', 'mid', 'late', 'chatHistory'],
        prompts: {
            early: { ...atDepth, injection_order: 150, content: 'High' },
            lower: { ...atDepth, injection_order: 50, content: 'Low' },
            mid: { ...atDepth, content: 'Middle' },
            late: { ...atDepth, injection_depth: 0, role: 'assistant', content: 'End' },
        },
        content: { messages: history },
        inject: (depth, role) => (depth === 1 ? ['Note', 'Other'][role] : ''),
    });
    expect(chat).toStrictEqual([
        main,
        start,
        user('First'),
        assistant('Older'),
        system('Low'),
        user('Other'),
        system('Middle\nNote'),
        system('High'),
        hello,
        assistant('End'),
    ]);
});

test('group examples take the speaker from the first line of each assistant turn', () => {
    const blocks = formatChatExamples(
        [
            '<START>\nIvy: Hi\nRose: Hey\nIvy: More\nMira: Again',
            '<START>\nMira: Hi\nRose: Hey',
            '<START>\nMira:\nRose: Hey',
        ],
        { name1: 'Ivy', name2: 'Mira', selectedGroup: 'crew', getGroupNames: () => ['Mira', 'Rose'] },
    );
    expect(blocks.map((block) => block.map((message) => message.content))).toEqual([
        ['Ivy: Hi', 'Rose: Hey', 'Ivy: More', 'Mira: Again'],
        ['Mira: Hi\nRose: Hey'],
        ['Mira:\nRose: Hey'],
    ]);
});

test('pinned examples fit as complete blocks after protecting the latest user turn', async () => {
    const content = { messages: history, messageExamples: examples };
    const power = { pin_examples: true };
    const pinned = await build({ budget: 7, power, content });
    expect(pinned.chat).toStrictEqual([main, system('Examples'), ...examples[0], start, hello]);
    expect(pinned.counts.dialogueExamples).toBe(3);
    const short = await build({ budget: 6, power, content });
    expect(short.chat).toStrictEqual([main, start, ...history.toReversed()]);
    expect((await build({ budget: 7, content })).chat).toStrictEqual(short.chat);
});

test('history fits at equality, drops only optional messages and reports a mandatory overflow', async () => {
    const content = { messages: history };
    const exact = await build({ budget: 6, content });
    expect(exact.chat).toStrictEqual([main, start, ...history.toReversed()]);
    expect(exact.chat.map((message) => exact.promptParts.get(message)?.optional)).toEqual([
        false,
        false,
        true,
        true,
        false,
    ]);
    expect((await build({ budget: 5, content })).chat).toStrictEqual([main, start, assistant('Older'), hello]);
    await expect(build({ budget: 3, content })).rejects.toMatchObject({
        name: 'TokenBudgetExceeded',
        message:
            'The required prompt (your latest message) exceeds the configured context. Increase context or shorten the prompt.',
    });
});

test('group nudge follows the protected turn, with replacement only when affordable', async () => {
    const options = {
        group: true,
        settings: { send_if_empty: 'Go' },
        content: { messages: [assistant('Recent'), hello, assistant('Old')] },
    };
    const turn = [main, system('Group'), hello, assistant('Recent')];
    expect((await build({ ...options, budget: 7 })).chat).toStrictEqual([...turn, user('Go'), system('Reply as Mira')]);
    expect((await build({ ...options, budget: 6 })).chat).toStrictEqual([...turn, system('Reply as Mira')]);
});

test('continue without prefill moves the last non-injection ahead of its nudge', async () => {
    const { chat } = await build({
        content: { type: 'continue', cyclePrompt: '  Partial  ', messages: [assistant('Partial'), hello] },
        inject: (depth, role) => (depth === 0 && role === 0 ? 'Note' : ''),
    });
    expect(chat).toStrictEqual([main, start, hello, system('Note'), assistant('Partial'), system('Continue Partial')]);
});

test('only Claude prepends the assistant prefill when continuing a named message', async () => {
    const content = {
        type: 'continue',
        messages: [assistant('Partial', { name: 'Old Tom' }), user('Hi', { name: 'Ivy' })],
    };
    for (const source of ['openai', 'claude', 'makersuite']) {
        const { chat } = await build({
            content,
            settings: { chat_completion_source: source, continue_prefill: true, names_behavior: 1 },
        });
        const text = source === 'claude' ? 'Prefill\n\nPartial' : 'Partial';
        expect(chat).toStrictEqual([main, start, user('Hi', { name: 'Ivy' }), assistant(text, { name: 'Old_Tom' })]);
    }
});

test('impersonation suppresses the group nudge and places the quiet instruction last', async () => {
    const { chat } = await build({ group: true, content: { type: 'impersonate', quietPrompt: 'Quiet' } });
    expect(chat).toStrictEqual([main, system('Group'), hello, system('Reply as Ivy'), system('Quiet')]);
});

test('quiet generation appends an image after the text instruction', async () => {
    const { chat } = await build({ content: { type: 'quiet', quietPrompt: 'Look', quietImage: picture } });
    expect(chat).toStrictEqual([main, start, hello, system([{ type: 'text', text: 'Look' }, imagePart])]);
});

test('squashing a note with a quiet image merges the text and keeps the image', async () => {
    const { chat, promptParts } = await build({
        settings: { squash_system_messages: true },
        messageTokens: ({ content }) => {
            if (typeof content !== 'string' && !Array.isArray(content)) throw new Error('Expected message content');
            return 1 + content.length;
        },
        content: {
            type: 'quiet',
            quietPrompt: 'Describe',
            quietImage: picture,
            messages: [system('Scene', { mediaDisplay: 'list', media: [{ url: picture }] }), hello],
        },
        inject: (depth, role) => (depth === 0 && role === 0 ? 'Note' : ''),
    });
    const last = chat.at(-1);
    expect(last).toStrictEqual(
        system([{ type: 'text', text: 'Scene' }, imagePart, { type: 'text', text: 'Note\nDescribe' }, imagePart]),
    );
    if (!last) throw new Error('Expected a squashed system message');
    const tokens = 1 + 'Scene\nNote\nDescribe'.length + 2 * 85;
    expect(promptParts.get(last)).toEqual({ tokens, optional: false });
});

test('inspection sees unsquashed sections and named examples stay separate', async () => {
    const options = {
        order: ['main', 'charDescription', 'dialogueExamples', 'chatHistory'],
        settings: { squash_system_messages: true },
        content: { charDescription: 'Card', messageExamples: examples },
    };
    const live = await build(options);
    expect(live.chat).toStrictEqual([system('Main\nCard'), system('Examples'), ...examples[0], start, hello]);
    expect(live.counts.charDescription).toBe(1);
    expect(live.counts.main).toBe(1);
    const dry = await build({ ...options, dryRun: true });
    expect(dry.chat).toStrictEqual([main, system('Card'), ...live.chat.slice(1)]);
});

test('group history keeps ignored slots and strips tool signatures only on a model mismatch', () => {
    const extra = { api: 'vertexai', model: 'gemini', reasoning_signature: 'thought', tool_invocations: [invocation] };
    const messages = formatChatHistory(
        [
            { name: 'Mira', mes: 'First\r\nline', extra },
            { name: 'Ivy', mes: 'Hidden', extra: { [IGNORE_SYMBOL]: true } },
            { name: 'Vela', mes: 'Next', extra },
            { name: 'Mira', mes: 'Last', extra: { ...extra, model: 'other' } },
        ],
        {
            settings: { chat_completion_source: 'vertexai', names_behavior: 0 },
            name1: 'Ivy',
            name2: 'Mira',
            narrator: 'narrator',
            selectedGroup: 'crew',
            getChatCompletionModel: () => 'gemini',
            getMediaDisplay: () => 'list',
            getMediaIndex: () => 0,
        },
    );
    expect(messages[3]).toMatchObject({ content: 'Mira: First\nline', signature: 'thought' });
    expect(2 in messages).toBe(false);
    expect(messages[1]).toMatchObject({ signature: null, invocations: [invocation] });
    if (!messages[0].invocations) throw new Error('Expected the tool call from the last message');
    expect(messages[0].invocations[0]).not.toHaveProperty('signature');
    expect(invocation.signature).toBe('token');
});

test('inline audio and video follow the text in attachment order', async () => {
    const audio = 'data:audio/wav;base64,ABCD';
    const video = 'data:video/mp4;base64,ABCD';
    const media = [
        { type: 'audio', url: audio },
        { type: 'video', url: video },
    ];
    const { chat } = await build({ content: { messages: [user('Look', { mediaDisplay: 'list', media })] } });
    expect(chat).toStrictEqual([
        main,
        start,
        user([
            { type: 'text', text: 'Look' },
            { type: 'audio_url', audio_url: { url: audio } },
            { type: 'video_url', video_url: { url: video, detail: 'low' } },
        ]),
    ]);
});

test.each(['makersuite', 'vertexai', 'openrouter'])(
    'selected gallery image and Gemini signatures survive %s history and tool calls',
    async (source) => {
        const messages = [
            assistant('', { invocations: [invocation] }),
            assistant('Found', { signature: 'thought' }),
            user('Look', { mediaDisplay: 'gallery', mediaIndex: 1, media: [{ url: 'unused' }, { url: picture }] }),
        ];
        const { chat, count } = await build({
            content: { messages },
            settings: { chat_completion_source: source, openrouter_model: 'google/gemini-3-pro' },
        });
        expect(chat).toStrictEqual([
            main,
            start,
            user([{ type: 'text', text: 'Look' }, imagePart]),
            assistant('Found', { signature: 'thought' }),
            assistant(undefined, { tool_calls: [{ ...toolCall, signature: 'token' }] }),
            toolResult,
        ]);
        expect(count).toBe(3);
    },
);

test('tool reasoning falls back to assistant text in the active chain, excluding signatures', async () => {
    const messages = [
        assistant('', { invocations: [invocation] }),
        assistant('Found', { reasoning: 'thinking', signature: 'hidden' }),
        hello,
    ];
    const { chat } = await build({
        settings: { chat_completion_source: 'custom', tool_reasoning_mode: 'active_chain' },
        content: { messages },
    });
    expect(chat).toStrictEqual([
        main,
        start,
        hello,
        assistant('Found'),
        assistant(undefined, { tool_calls: [toolCall], reasoning: 'thinking' }),
        toolResult,
    ]);
});

test('OpenRouter can forward reasoning across an intervening reply since the last user', async () => {
    const messages = [
        assistant('', { invocations: [invocation] }),
        assistant('Next'),
        assistant('Found', { reasoning: 'thinking' }),
        hello,
    ];
    const { chat } = await build({
        settings: { chat_completion_source: 'openrouter', tool_reasoning_mode: 'since_last_user' },
        content: { messages },
    });
    expect(chat).toStrictEqual([
        main,
        start,
        hello,
        assistant('Found'),
        assistant('Next'),
        assistant(undefined, { tool_calls: [toolCall], reasoning: 'thinking' }),
        toolResult,
    ]);
});

test('the prompt-ready event runs after rendering and before the returned message count', async () => {
    const { calls, chat, count } = await build({
        maxDepth: 0,
        onReady: async (messages) => {
            await Promise.resolve();
            messages.push(user('extension'));
        },
    });
    expect(calls).toEqual([
        'request',
        ['message', main],
        ['message', system('Reply as Ivy')],
        ['extension', 1, 0, '\n', 0, false],
        ['extension', 1, 0, '\n', 1, false],
        ['extension', 1, 0, '\n', 2, false],
        ['message', start],
        ['message', hello],
        ['render', 2],
        'ready',
    ]);
    expect(chat).toStrictEqual([main, start, hello, user('extension')]);
    expect(count).toBe(2);
});
