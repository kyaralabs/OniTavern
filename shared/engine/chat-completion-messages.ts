import { chat_completion_sources } from './prompt-constants.ts';

import type { TokenMessage } from './tokenizers.ts';

type ContentPart =
    | { type: 'text'; text: string }
    | { type: 'image_url'; image_url: { url: string; detail: string } }
    | { type: 'video_url'; video_url: { url: string; detail: string } }
    | { type: 'audio_url'; audio_url: { url: string } };

export type ToolInvocation = {
    id: string;
    name: string;
    parameters: string;
    result: string;
    signature?: string | null;
    reasoning?: string | null;
};

// Thrown by ChatCompletion when a requested prompt couldn't be found.
export class IdentifierNotFoundError extends Error {
    constructor(identifier: string) {
        super(`Identifier ${identifier} not found.`);
        this.name = 'IdentifierNotFoundError';
    }
}

// Thrown by ChatCompletion when the token budget is unexpectedly exceeded
export class TokenBudgetExceededError extends Error {
    constructor(identifier = '') {
        super(
            'The required prompt (' +
                identifier +
                ') exceeds the configured context. Increase context or shorten the prompt.',
        );
        this.name = 'TokenBudgetExceeded';
    }
}

/**
 * Bind token counting and media access once. The inspector, builder and request retry
 * must all use the same constructors and the same fitting metadata.
 */
export function createChatCompletionTypes({
    settings,
    defaultImageQuality,
    messageTokens,
    getInputBudget,
    promptParts,
    fetchMedia,
    isDataURL,
    getBase64Async,
    createThumbnail,
    getImageSizeFromDataURL,
    getAudioDurationFromDataURL,
    getVideoDurationFromDataURL,
}: {
    settings: { inline_image_quality: string; chat_completion_source: string };
    defaultImageQuality: string;
    messageTokens: (message: TokenMessage) => number;
    getInputBudget: (response: number) => number;
    promptParts: WeakMap<object, { tokens: number; optional: boolean }>;
    fetchMedia: (url: string, options: RequestInit) => Promise<Response>;
    isDataURL: (url: string) => boolean;
    getBase64Async: (blob: Blob) => Promise<string>;
    createThumbnail: (url: string, width: number | null, height: number | null) => Promise<string>;
    getImageSizeFromDataURL: (url: string) => Promise<{ width: number; height: number }>;
    getAudioDurationFromDataURL: (url: string) => Promise<number>;
    getVideoDurationFromDataURL: (url: string) => Promise<number>;
}) {
    /**
     * Used for creating, managing, and interacting with a specific message object.
     */
    class Message {
        static tokensPerImage = 85;
        optionalHistory = false;

        tokens: number;

        #textTokens: number | undefined;

        identifier: string | undefined;

        role: string;

        content: string | ContentPart[] | undefined;

        name: string | undefined;

        tool_call: object | null = null;

        declare tool_calls?: {
            id: string;
            type: 'function';
            function: { arguments: string; name: string };
            signature?: string;
        }[];

        signature: string | null = null;

        reasoning: string | null = null;

        /**
         * @param role The role of the entity creating the message.
         * @param content The actual content of the message.
         * @param identifier A unique identifier for the message.
         */
        constructor(role: string | undefined, content: string | undefined, identifier: string | undefined) {
            this.identifier = identifier;
            this.role = role as string;
            this.content = content;

            if (!this.role) {
                console.log(`Message role not set, defaulting to 'system' for identifier '${this.identifier}'`);
                this.role = 'system';
            }

            this.tokens = content ? messageTokens({ role: this.role, content }) : 0;
        }

        /**
         * Reconstruct the message from a tool invocation.
         * @param invocations The tool invocations to reconstruct the message from.
         * @param includeSignature Whether to include the signature in the tool calls.
         * @param includeReasoning Whether to include plaintext reasoning fallback.
         */
        setToolCalls(invocations: ToolInvocation[], includeSignature: boolean, includeReasoning: boolean = false) {
            this.tool_calls = invocations.map((i) => ({
                id: i.id,
                type: 'function',
                function: {
                    arguments: i.parameters,
                    name: i.name,
                },
                ...(includeSignature && i.signature ? { signature: i.signature } : {}),
            }));
            const fallbackReasoning =
                invocations.find((i) => typeof i.reasoning === 'string' && i.reasoning.length > 0)?.reasoning || null;
            this.reasoning = includeReasoning ? fallbackReasoning : null;
            this.tokens = messageTokens({
                role: this.role,
                tool_calls: JSON.stringify(this.tool_calls),
                ...(this.reasoning ? { reasoning: this.reasoning } : {}),
            });
        }

        /**
         * Add a name to the message.
         * @param name Name to set for the message.
         */
        setName(name: string) {
            this.name = name;
            this.tokens = messageTokens({ role: this.role, content: this.content, name });
        }

        /**
         * Ensures the content is an array. If it's a string, converts it to an array with a single text object.
         * @returns Content as an array
         */
        ensureContentIsArray(): ContentPart[] {
            // Remember the text and framing cost before adding any media.
            this.#textTokens ??= this.tokens;
            const textContent = this.content;
            if (!Array.isArray(this.content)) {
                this.content = [];
                if (typeof textContent === 'string') {
                    this.content.push({ type: 'text', text: textContent });
                }
            }
            return this.content;
        }

        /** @param message Next system message to squash into this one. */
        appendContent(message: Message) {
            if (typeof this.content === 'string' && typeof message.content === 'string') {
                this.content += '\n' + message.content;
                this.tokens = messageTokens({ role: this.role, content: this.content });
                return;
            }

            const parts = this.ensureContentIsArray();
            const next = message.ensureContentIsArray();
            const mediaTokens =
                this.tokens - (this.#textTokens as number) + (message.tokens - (message.#textTokens as number));
            const tail = parts.at(-1);
            if (tail?.type === 'text' && next[0]?.type === 'text') {
                tail.text += '\n' + next[0].text;
                parts.push(...next.slice(1));
            } else {
                parts.push(...next);
            }

            const content = parts
                .filter((part) => part.type === 'text')
                .map((part) => part.text)
                .join('\n');
            this.#textTokens = messageTokens({ role: this.role, content });
            this.tokens = this.#textTokens + mediaTokens;
        }

        /**
         * Adds an image to the message.
         * @param image Image URL or Data URL.
         */
        async addImage(image: string): Promise<void> {
            this.content = this.ensureContentIsArray();
            const isDataUrl = isDataURL(image);
            if (!isDataUrl) {
                try {
                    const response = await fetchMedia(image, { method: 'GET', cache: 'force-cache' });
                    if (!response.ok) throw new Error('Failed to fetch image');
                    const blob = await response.blob();
                    image = await getBase64Async(blob);
                } catch (error) {
                    console.error('Image adding skipped', error);
                    return;
                }
            }

            image = await this.compressImage(image);

            const quality = settings.inline_image_quality || defaultImageQuality;
            this.content.push({ type: 'image_url', image_url: { url: image, detail: quality } });

            try {
                const tokens = await this.getImageTokenCost(image, quality);
                this.tokens += tokens;
            } catch (error) {
                this.tokens += Message.tokensPerImage;
                console.error('Failed to get image token cost', error);
            }
        }

        /**
         * Adds a video to the message.
         * @param video Video URL or Data URL.
         */
        async addVideo(video: string): Promise<void> {
            this.content = this.ensureContentIsArray();
            const isDataUrl = isDataURL(video);
            if (!isDataUrl) {
                try {
                    const response = await fetchMedia(video, { method: 'GET', cache: 'force-cache' });
                    if (!response.ok) throw new Error('Failed to fetch video');
                    const blob = await response.blob();
                    video = await getBase64Async(blob);
                } catch (error) {
                    console.error('Video adding skipped', error);
                    return;
                }
            }

            // Note: No compression for videos (unlike images)
            const quality = settings.inline_image_quality || defaultImageQuality;
            this.content.push({ type: 'video_url', video_url: { url: video, detail: quality } });

            try {
                // Using Gemini calculation (263 tokens per second)
                const duration = await getVideoDurationFromDataURL(video);
                this.tokens += 263 * Math.ceil(duration);
            } catch (error) {
                // Convservative estimate for video token cost without knowing duration
                this.tokens += 263 * 40; // ~40 second video (60 seconds max)
                console.error('Failed to get video token cost', error);
            }
        }

        /**
         * Adds a audio to the message.
         * @param audio Audio URL or Data URL.
         */
        async addAudio(audio: string): Promise<void> {
            this.content = this.ensureContentIsArray();
            const isDataUrl = isDataURL(audio);
            if (!isDataUrl) {
                try {
                    const response = await fetchMedia(audio, { method: 'GET', cache: 'force-cache' });
                    if (!response.ok) throw new Error('Failed to fetch audio');
                    const blob = await response.blob();
                    audio = await getBase64Async(blob);
                } catch (error) {
                    console.error('Audio adding skipped', error);
                    return;
                }
            }

            this.content.push({ type: 'audio_url', audio_url: { url: audio } });

            try {
                // Using Gemini calculation (32 tokens per second)
                const duration = await getAudioDurationFromDataURL(audio);
                this.tokens += 32 * Math.ceil(duration);
            } catch (error) {
                // Estimate for audio token cost without knowing duration
                const tokens = 32 * 300; // ~5 minute audio
                this.tokens += tokens;
                console.error('Failed to get audio token cost', error);
            }
        }

        /**
         * Compress an image if it exceeds the size threshold for the current chat completion source.
         * @param image Data URL of the image.
         * @returns Compressed image as a Data URL.
         */
        async compressImage(image: string): Promise<string> {
            const compressImageSources = [
                chat_completion_sources.OPENROUTER,
                chat_completion_sources.MAKERSUITE,
                chat_completion_sources.MISTRALAI,
                chat_completion_sources.VERTEXAI,
            ];
            const sizeThreshold = 2 * 1024 * 1024;
            const dataSize = image.length * 0.75;
            const safeMimeTypes = ['image/jpeg', 'image/png', 'image/webp'];
            const mimeType = image?.split(';')?.[0]?.split(':')?.[1];
            if (compressImageSources.includes(settings.chat_completion_source) && dataSize > sizeThreshold) {
                const maxSide = 2048;
                image = await createThumbnail(image, maxSide, maxSide);
            } else if (!safeMimeTypes.includes(mimeType)) {
                image = await createThumbnail(image, null, null);
            }
            return image;
        }

        /**
         * Get the token cost of an image.
         * @param dataUrl Data URL of the image.
         * @param quality String representing the quality of the image. Can be 'low', 'auto', or 'high'.
         * @returns The token cost of the image.
         */
        async getImageTokenCost(dataUrl: string, quality: string): Promise<number> {
            if (quality === 'low') {
                return Message.tokensPerImage;
            }

            const size = await getImageSizeFromDataURL(dataUrl);

            // If the image is small enough, we can use the low quality token cost
            if (quality === 'auto' && size.width <= 512 && size.height <= 512) {
                return Message.tokensPerImage;
            }

            /*
             * Images are first scaled to fit within a 2048 x 2048 square, maintaining their aspect ratio.
             * Then, they are scaled such that the shortest side of the image is 768px long.
             * Finally, we count how many 512px squares the image consists of.
             * Each of those squares costs 170 tokens. Another 85 tokens are always added to the final total.
             * https://platform.openai.com/docs/guides/vision/calculating-costs
             */

            const scale = 2048 / Math.min(size.width, size.height);
            const scaledWidth = Math.round(size.width * scale);
            const scaledHeight = Math.round(size.height * scale);

            const finalScale = 768 / Math.min(scaledWidth, scaledHeight);
            const finalWidth = Math.round(scaledWidth * finalScale);
            const finalHeight = Math.round(scaledHeight * finalScale);

            const squares = Math.ceil(finalWidth / 512) * Math.ceil(finalHeight / 512);
            const tokens = squares * 170 + 85;
            return tokens;
        }

        /**
         * Create a new Message instance from a prompt.
         * @param prompt The prompt object.
         * @returns A new instance of Message.
         */
        static fromPrompt(prompt: { role?: string; content?: string; identifier?: string }): Message {
            return new Message(prompt.role, prompt.content, prompt.identifier);
        }

        /**
         * Returns the number of tokens in the message.
         * @returns Number of tokens in the message.
         */
        getTokens(): number {
            return this.tokens;
        }
    }

    /**
     * Used for creating, managing, and interacting with a collection of Message instances.
     */
    class MessageCollection {
        collection: (Message | MessageCollection)[] = [];
        identifier;

        /**
         * @param identifier A unique identifier for the MessageCollection.
         * @param items An array of Message or MessageCollection instances to be added to the collection.
         */
        constructor(identifier: string, ...items: (Message | MessageCollection)[]) {
            for (const item of items) {
                if (!(item instanceof Message || item instanceof MessageCollection)) {
                    throw new Error('Only Message and MessageCollection instances can be added to MessageCollection');
                }
            }

            this.collection.push(...items);
            this.identifier = identifier;
        }

        /**
         * Method to get the collection of messages.
         * @returns The collection of Message instances.
         */
        getCollection(): (Message | MessageCollection)[] {
            return this.collection;
        }

        /**
         * Add a new item to the collection.
         * @param item The Message or MessageCollection instance to be added.
         */
        add(item: Message | MessageCollection) {
            this.collection.push(item);
        }

        /**
         * Get an item from the collection by its identifier.
         * @param identifier The identifier of the item to be found.
         * @returns The found item, or undefined if no item was found.
         */
        getItemByIdentifier(identifier: string): Message | MessageCollection | undefined {
            return this.collection.find((item) => item?.identifier === identifier);
        }

        /**
         * Check if an item with the given identifier exists in the collection.
         * @param identifier The identifier to check.
         * @returns True if an item with the given identifier exists, false otherwise.
         */
        hasItemWithIdentifier(identifier: string): boolean {
            return this.collection.some((message) => message.identifier === identifier);
        }

        /**
         * Get the total number of tokens in the collection.
         * @returns The total number of tokens.
         */
        getTokens(): number {
            return this.collection.reduce((tokens, message) => tokens + message.getTokens(), 0);
        }

        /**
         * Combines message collections into a single collection.
         * @returns The collection of messages flattened into a single array.
         */
        flatten(): Message[] {
            return this.collection.reduce((acc, message) => {
                if (message instanceof MessageCollection) {
                    acc.push(...message.flatten());
                } else {
                    acc.push(message);
                }
                return acc;
            }, [] as Message[]);
        }
    }

    /**
     * OpenAI API chat completion representation
     * const map = [{identifier: 'example', message: {role: 'system', content: 'exampleContent'}}, ...];
     *
     * This class creates a chat context that can be sent to Open AI's api
     * Includes message management and token budgeting.
     * @see https://platform.openai.com/docs/guides/gpt/chat-completions-api
     */
    class ChatCompletion {
        declare tokenBudget: number;
        declare messages: MessageCollection;
        declare loggingEnabled: boolean;
        declare overriddenPrompts: string[];
        declare margin?: number;

        /**
         * Combines consecutive system messages into one if they have no name attached.
         */
        squashSystemMessages() {
            const excludeList: (string | undefined)[] = ['newMainChat', 'newChat', 'groupNudge'];

            const shouldSquash = (message: Message) =>
                !excludeList.includes(message.identifier) && message.role === 'system' && !message.name;

            const squashedMessages: Message[] = [];

            for (const message of this.messages.flatten()) {
                // Force exclude empty messages
                if (message.role === 'system' && !message.content) {
                    continue;
                }

                const lastMessage = squashedMessages.at(-1);
                if (!lastMessage || !shouldSquash(message) || !shouldSquash(lastMessage)) {
                    squashedMessages.push(message);
                    continue;
                }

                lastMessage.optionalHistory &&= message.optionalHistory;
                lastMessage.appendContent(message);
            }

            this.messages.collection = squashedMessages;
        }

        /**
         * Initializes a new instance of ChatCompletion.
         * Sets up the initial token budget and a new message collection.
         */
        constructor() {
            this.tokenBudget = 0;
            this.messages = new MessageCollection('root');
            this.loggingEnabled = false;

            this.overriddenPrompts = [];
        }

        /**
         * Retrieves all messages.
         * @returns The MessageCollection instance holding all messages.
         */
        getMessages(): MessageCollection {
            return this.messages;
        }

        /**
         * Calculates and sets the token budget based on context and response.
         * @param context The prompt editor also supplies the numeric slider value as text.
         * @param response Number of tokens in the response.
         */
        setTokenBudget(context: number | string, response: number) {
            this.log(`Prompt tokens: ${context}`);
            this.log(`Completion tokens: ${response}`);

            this.tokenBudget = getInputBudget(response);
            this.margin = (context as number) - response - this.tokenBudget;

            this.log(`Token budget: ${this.tokenBudget}`);
        }

        /**
         * Adds a message or message collection to the collection.
         * @param collection The message or message collection to add.
         * @param position The position at which to add the collection.
         * @returns The current instance for chaining.
         */
        add(collection: Message | MessageCollection, position: number | null = null): ChatCompletion {
            this.validateMessageCollection(collection);
            this.checkTokenBudget(collection, collection.identifier);

            if (null !== position && -1 !== position) {
                this.messages.collection[position] = collection;
            } else {
                this.messages.collection.push(collection);
            }

            this.decreaseTokenBudgetBy(collection.getTokens());

            this.log(`Added ${collection.identifier}. Remaining tokens: ${this.tokenBudget}`);

            return this;
        }

        /**
         * Inserts a message at the start of the specified collection.
         * @param message The message to insert.
         * @param identifier The identifier of the collection where to insert the message.
         */
        insertAtStart(message: Message, identifier: string) {
            this.insert(message, identifier, 'start');
        }

        /**
         * Inserts a message at the end of the specified collection.
         * @param message The message to insert.
         * @param identifier The identifier of the collection where to insert the message.
         */
        insertAtEnd(message: Message, identifier: string) {
            this.insert(message, identifier, 'end');
        }

        /**
         * Inserts a message at the specified position in the specified collection.
         * @param message The message to insert.
         * @param identifier The identifier of the collection where to insert the message.
         * @param position The position at which to insert the message ('start' or 'end').
         */
        insert(message: Message, identifier: string, position: string | number = 'end') {
            this.validateMessage(message);
            this.checkTokenBudget(message, message.identifier);

            const index = this.findMessageIndex(identifier);
            if (message.content || message.tool_calls) {
                const target = this.messages.collection[index] as MessageCollection;
                if ('start' === position) target.collection.unshift(message);
                else if ('end' === position) target.collection.push(message);
                else if (typeof position === 'number') target.collection.splice(position, 0, message);

                this.decreaseTokenBudgetBy(message.getTokens());

                this.log(`Inserted ${message.identifier} into ${identifier}. Remaining tokens: ${this.tokenBudget}`);
            }
        }

        /** Remove the last item of the collection */
        removeLastFrom(identifier: string) {
            const index = this.findMessageIndex(identifier);
            const message = (this.messages.collection[index] as MessageCollection).collection.pop();

            if (!message) {
                this.log(`No message to remove from ${identifier}`);
                return;
            }

            this.increaseTokenBudgetBy(message.getTokens());

            this.log(`Removed ${message.identifier} from ${identifier}. Remaining tokens: ${this.tokenBudget}`);
        }

        /**
         * Checks if the token budget can afford the tokens of the specified message.
         * @param message The message to check for affordability.
         * @returns True if the budget can afford the message, false otherwise.
         */
        canAfford(message: Message | MessageCollection): boolean {
            return 0 <= this.tokenBudget - message.getTokens();
        }

        /**
         * Checks if the token budget can afford the tokens of all the specified messages.
         * @param messages The messages to check for affordability.
         * @returns True if the budget can afford all the messages, false otherwise.
         */
        canAffordAll(messages: Message[]): boolean {
            return 0 <= this.tokenBudget - messages.reduce((total, message) => total + message.getTokens(), 0);
        }

        /**
         * Checks if a message with the specified identifier exists in the collection.
         * @param identifier The identifier to check for existence.
         * @returns True if a message with the specified identifier exists, false otherwise.
         */
        has(identifier: string): boolean {
            return this.messages.hasItemWithIdentifier(identifier);
        }

        /**
         * Retrieves the total number of tokens in the collection.
         * @returns The total number of tokens.
         */
        getTotalTokenCount(): number {
            return this.messages.getTokens();
        }

        /**
         * Retrieves the chat as a flattened array of messages.
         */
        getChat() {
            const chat = [];
            for (const item of this.messages.flatten()) {
                if (!item.content && !item.tool_calls) continue;
                const message = {
                    role: item.role,
                    content: item.content,
                    ...(item.name ? { name: item.name } : {}),
                    ...(item.tool_calls ? { tool_calls: item.tool_calls } : {}),
                    ...(item.role === 'tool' ? { tool_call_id: item.identifier } : {}),
                    ...(item.signature ? { signature: item.signature } : {}),
                    ...(item.reasoning ? { reasoning: item.reasoning } : {}),
                };
                // Keep fitting metadata out of the wire format and saved chat.
                promptParts.set(message, { tokens: item.tokens, optional: item.optionalHistory });
                chat.push(message);
            }
            return chat;
        }

        /**
         * Logs an output message to the console if logging is enabled.
         * @param output The output message to log.
         */
        log(output: string) {
            if (this.loggingEnabled) console.log('[ChatCompletion] ' + output);
        }

        /**
         * Enables logging of output messages to the console.
         */
        enableLogging() {
            this.loggingEnabled = true;
        }

        /**
         * Disables logging of output messages to the console.
         */
        disableLogging() {
            this.loggingEnabled = false;
        }

        /**
         * Validates if the given argument is an instance of MessageCollection.
         * Throws an error if the validation fails.
         * @param collection The collection to validate.
         */
        validateMessageCollection(collection: MessageCollection | Message) {
            if (!(collection instanceof MessageCollection)) {
                console.log(collection);
                throw new Error('Argument must be an instance of MessageCollection');
            }
        }

        /**
         * Validates if the given argument is an instance of Message.
         * Throws an error if the validation fails.
         * @param message The message to validate.
         */
        validateMessage(message: Message) {
            if (!(message instanceof Message)) {
                console.log(message);
                throw new Error('Argument must be an instance of Message');
            }
        }

        /**
         * Checks if the token budget can afford the tokens of the given message.
         * Throws an error if the budget can't afford the message.
         * @param message The message to check.
         * @param identifier The identifier of the message.
         */
        checkTokenBudget(message: Message | MessageCollection, identifier: string | undefined) {
            if (message.getTokens() > this.tokenBudget + (this.margin as number)) {
                throw new TokenBudgetExceededError(identifier);
            }
        }

        /**
         * Reserves the tokens required by the given message from the token budget.
         * @param message The message whose tokens to reserve.
         */
        reserveBudget(message: Message | MessageCollection | number) {
            const tokens = typeof message === 'number' ? message : message.getTokens();
            if (tokens > this.tokenBudget + (this.margin as number)) {
                throw new TokenBudgetExceededError(
                    typeof message === 'number' ? 'request overhead or tools' : message.identifier,
                );
            }
            this.decreaseTokenBudgetBy(tokens);
        }

        /**
         * Frees up the tokens used by the given message from the token budget.
         * @param message The message whose tokens to free.
         */
        freeBudget(message: Message | MessageCollection) {
            this.increaseTokenBudgetBy(message.getTokens());
        }

        /**
         * Increases the token budget by the given number of tokens.
         * This function should be used sparingly, per design the completion should be able to work with its initial budget.
         * @param tokens The number of tokens to increase the budget by.
         */
        increaseTokenBudgetBy(tokens: number) {
            this.tokenBudget += tokens;
        }

        /**
         * Decreases the token budget by the given number of tokens.
         * This function should be used sparingly, per design the completion should be able to work with its initial budget.
         * @param tokens The number of tokens to decrease the budget by.
         */
        decreaseTokenBudgetBy(tokens: number) {
            this.tokenBudget -= tokens;
        }

        /**
         * Finds the index of a message in the collection by its identifier.
         * Throws an error if a message with the given identifier is not found.
         * @param identifier The identifier of the message to find.
         * @returns The index of the message in the collection.
         */
        findMessageIndex(identifier: string): number {
            const index = this.messages.collection.findIndex((item) => item?.identifier === identifier);
            if (index < 0) {
                throw new IdentifierNotFoundError(identifier);
            }
            return index;
        }

        /**
         * Sets the list of overridden prompts.
         * @param list A list of prompts that were overridden.
         */
        setOverriddenPrompts(list: string[]) {
            this.overriddenPrompts = list;
        }

        getOverriddenPrompts() {
            return this.overriddenPrompts ?? [];
        }
    }

    return { Message, MessageCollection, ChatCompletion };
}

export type ChatCompletionTypes = ReturnType<typeof createChatCompletionTypes>;
export type ChatCompletion = InstanceType<ChatCompletionTypes['ChatCompletion']>;
export type MessageCollection = InstanceType<ChatCompletionTypes['MessageCollection']>;
