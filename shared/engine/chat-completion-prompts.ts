import type { ChatCompletion, MessageCollection } from './chat-completion-messages.ts';

export const DEFAULT_ORDER = 100;

export const INJECTION_POSITION = {
    RELATIVE: 0,
    ABSOLUTE: 1,
};

/**
 * Represents a prompt.
 */
export class Prompt {
    /** Indicates if the prompt is enabled. */
    enabled: boolean | undefined;

    /** Unique identifier for the prompt. */
    identifier: string | undefined;

    /** Role of the prompt, e.g., 'system', 'user', etc. */
    role: string | undefined;

    /** Content of the prompt. */
    content: string | undefined;

    /** Display name of the prompt. */
    name: string | undefined;

    /** Indicates if the prompt is a system prompt. */
    system_prompt: boolean | undefined;

    /** Position of the prompt in the prompt list. */
    position: string | number | false | undefined;

    /** Inject position of the prompt (relative = 0 or in-chat = 1) */
    injection_position: number | undefined;

    /** Depth of the prompt in the chat. */
    injection_depth: number | undefined;

    /** Order of the prompt in the chat. */
    injection_order: number;

    /** Indicates if the prompt should not be overridden. */
    forbid_overrides: boolean | undefined;

    /** Prompt is added by an extension. */
    extension: boolean;

    /** A list of generation type triggers for the prompt injection. */
    injection_trigger: string[];

    /** Indicates if the prompt is a marker prompt. */
    marker: boolean | undefined;

    /**
     * Create a new Prompt instance.
     * @param param0 Object containing the properties of the prompt.
     */
    constructor({
        identifier,
        role,
        content,
        name,
        system_prompt,
        position,
        injection_depth,
        injection_position,
        forbid_overrides,
        extension,
        injection_order,
        injection_trigger,
    }: {
        /** The unique identifier of the prompt. */
        identifier?: string;
        /** The role associated with the prompt. */
        role?: string;
        /** The content of the prompt. */
        content?: string;
        /** The name of the prompt. */
        name?: string;
        /** Indicates if the prompt is a system prompt. */
        system_prompt?: boolean;
        /** The position of the prompt in the prompt list. */
        position?: string | number | false;
        /** The insert position of the prompt. */
        injection_position?: number;
        /** The depth of the prompt in the chat. */
        injection_depth?: number;
        /** The order of the prompt in the chat. */
        injection_order?: number;
        /** The generation type trigger for the prompt injection. */
        injection_trigger?: string[];
        /** Indicates if the prompt should not be overridden. */
        forbid_overrides?: boolean;
        /** Prompt is added by an extension. */
        extension?: boolean;
    } = {}) {
        this.identifier = identifier;
        this.role = role;
        this.content = content;
        this.name = name;
        this.system_prompt = system_prompt;
        this.position = position;
        this.injection_depth = injection_depth;
        this.injection_position = injection_position;
        this.forbid_overrides = forbid_overrides;
        this.extension = extension ?? false;
        this.injection_order = injection_order ?? DEFAULT_ORDER;
        this.injection_trigger = injection_trigger ?? [];
    }
}

/**
 * Representing a collection of prompts.
 */
export class PromptCollection {
    /** List of Prompts in the collection. */
    collection: Prompt[] = [];

    /** List of identifiers of prompts that have been overridden. */
    overriddenPrompts: string[] = [];

    /**
     * Create a new PromptCollection instance.
     * @param prompts An array of Prompt instances.
     */
    constructor(...prompts: Prompt[]) {
        this.add(...prompts);
    }

    /**
     * Checks if the provided instances are of the Prompt class.
     * @param prompts Instances to check.
     * @throws Will throw an error if one or more instances are not of the Prompt class.
     */
    checkPromptInstance(...prompts: Prompt[]) {
        for (const prompt of prompts) {
            if (!(prompt instanceof Prompt)) {
                throw new Error('Only Prompt instances can be added to PromptCollection');
            }
        }
    }

    /**
     * Adds new Prompt instances to the collection.
     * @param prompts An array of Prompt instances.
     */
    add(...prompts: Prompt[]) {
        this.checkPromptInstance(...prompts);
        this.collection.push(...prompts);
    }

    /**
     * Sets a Prompt instance at a specific position in the collection.
     * @param prompt The Prompt instance to set.
     * @param position The position in the collection to set the Prompt instance.
     */
    set(prompt: Prompt, position: number) {
        this.checkPromptInstance(prompt);
        this.collection[position] = prompt;
    }

    /**
     * Retrieves a Prompt instance from the collection by its identifier.
     * @param identifier The identifier of the Prompt instance to retrieve.
     * @returns The Prompt instance with the provided identifier, or undefined if not found.
     */
    get(identifier: string): Prompt | undefined {
        return this.collection.find((prompt) => prompt.identifier === identifier);
    }

    /**
     * Retrieves the index of a Prompt instance in the collection by its identifier.
     * @param identifier The identifier of the Prompt instance to find.
     * @returns The index of the Prompt instance in the collection, or -1 if not found.
     */
    index(identifier: string): number {
        return this.collection.findIndex((prompt) => prompt.identifier === identifier);
    }

    /**
     * Checks if a Prompt instance exists in the collection by its identifier.
     * @param identifier The identifier of the Prompt instance to check.
     * @returns true if the Prompt instance exists in the collection, false otherwise.
     */
    has(identifier: string): boolean {
        return this.index(identifier) !== -1;
    }

    /**
     * Overrides a prompt at a specific position in the collection.
     * @param prompt The Prompt instance to override.
     * @param position The position in the collection to override the Prompt instance.
     */
    override(prompt: Prompt, position: number) {
        this.set(prompt, position);
        this.overriddenPrompts.push(prompt.identifier as string);
    }
}

export type ActiveCharacter = { id: string | number; name?: string; group?: { members: string[] } };
export type PromptOrderEntry = { identifier: string; enabled: boolean };
export type PromptDefinition = Partial<Prompt> & { identifier: string };
export type PromptSettings = {
    prompts: PromptDefinition[];
    prompt_order: { character_id: string | number; order: PromptOrderEntry[] }[];
    names_behavior: number;
    openai_max_context: number | string;
    openai_max_tokens: number;
};

/**
 * The prompt order, substitutions and counts shared by generation and the inspector.
 * The manager can change the active character or replace the settings between builds.
 */
export class CompletionPrompts {
    declare serviceSettings: PromptSettings;
    declare activeCharacter: ActiveCharacter | null;
    declare overriddenPrompts: string[];
    declare messages: MessageCollection | null;
    declare tokenCounts: Record<string, number>;
    declare tokenUsage: number;
    declare error: string | null;

    #substituteParams;
    #isLoggingEnabled;

    constructor(
        settings: PromptSettings,
        activeCharacter: ActiveCharacter | null,
        substituteParams: (text?: string, values?: { original?: string; groupOverride?: string }) => string,
        isLoggingEnabled = () => false,
    ) {
        this.serviceSettings = settings;
        this.activeCharacter = activeCharacter;
        this.#substituteParams = substituteParams;
        this.#isLoggingEnabled = isLoggingEnabled;

        this.overriddenPrompts = [];
        this.messages = null;

        this.tokenCounts = {};
        this.tokenUsage = 0;
        this.error = null;
    }

    isPromptDisabledForActiveCharacter(identifier: string) {
        const promptOrderEntry = this.getPromptOrderEntry(this.activeCharacter, identifier);
        if (promptOrderEntry) return !promptOrderEntry.enabled;
        return false;
    }

    /** Get a list of group characters, regardless of whether they are active or not. */
    getActiveGroupCharacters(): string[] {
        // ToDo: Ideally, this should return the actual characters.
        return (this.activeCharacter?.group?.members || []).map(
            (member) => member && member.substring(0, member.lastIndexOf('.')),
        );
    }

    /**
     * Get the order of prompts for a specific character. If no character is specified or the character doesn't have a prompt list, an empty array is returned.
     * @param character The character to get the prompt list for.
     * @returns The prompt list for the character, or an empty array.
     */
    getPromptOrderForCharacter(character: ActiveCharacter | null): PromptOrderEntry[] {
        return !character
            ? []
            : (this.serviceSettings.prompt_order.find((list) => String(list.character_id) === String(character.id))
                  ?.order ?? []);
    }

    /**
     * Searches for a prompt list entry for a given character and identifier.
     * @param character Character object
     * @param identifier Identifier of the prompt list entry
     * @returns The prompt list entry object, or null if not found
     */
    getPromptOrderEntry(character: ActiveCharacter | null, identifier: string): PromptOrderEntry | null {
        return this.getPromptOrderForCharacter(character).find((entry) => entry.identifier === identifier) ?? null;
    }

    /**
     * Finds and returns a prompt by its identifier.
     * @param identifier Identifier of the prompt
     * @returns The prompt object, or null if not found
     */
    getPromptById(identifier: string): PromptDefinition | null {
        return this.serviceSettings.prompts.find((item) => item && item.identifier === identifier) ?? null;
    }

    /**
     * Enriches a generic object, creating a new prompt object in the process
     * @param prompt Prompt object
     * @returns An object with "role" and "content" properties
     */
    preparePrompt(prompt: Partial<Prompt>, original: string | null = null): Prompt {
        const substituteParams = this.#substituteParams;
        const groupMembers = this.getActiveGroupCharacters();
        const preparedPrompt = new Prompt(prompt);

        if (typeof original === 'string') {
            if (0 < groupMembers.length)
                preparedPrompt.content = substituteParams(prompt.content ?? '', {
                    original,
                    groupOverride: groupMembers.join(', '),
                });
            else preparedPrompt.content = substituteParams(prompt.content, { original });
        } else {
            if (0 < groupMembers.length)
                preparedPrompt.content = substituteParams(prompt.content ?? '', {
                    groupOverride: groupMembers.join(', '),
                });
            else preparedPrompt.content = substituteParams(prompt.content);
        }

        return preparedPrompt;
    }

    /**
     * Checks if a given name is accepted by OpenAi API
     * @link https://platform.openai.com/docs/api-reference/chat/create
     *      *
     */
    isValidName(name: string): boolean {
        const regex = /^[a-zA-Z0-9_]{1,64}$/;

        return regex.test(name);
    }

    sanitizeName(name: string) {
        return name.replace(/[^a-zA-Z0-9_]/g, '_').substring(0, 64);
    }

    /**
     * Returns a full list of prompts whose content markers have been substituted.
     * @param generationType The type of generation, e.g., 'continue' or 'quiet'.
     * @returns A PromptCollection object
     */
    getPromptCollection(generationType: string): PromptCollection {
        generationType = String(generationType || 'normal')
            .toLowerCase()
            .trim();
        const promptCollection = new PromptCollection();
        const promptOrder = this.getPromptOrderForCharacter(this.activeCharacter);

        promptOrder.forEach((entry) => {
            const prompt = this.getPromptById(entry.identifier);
            const allowedTrigger = entry.enabled && this.shouldTrigger(prompt, generationType);

            if (!prompt) {
                return;
            }

            if (allowedTrigger) {
                promptCollection.add(this.preparePrompt(prompt));
            } else if (entry.identifier === 'main') {
                // Some extensions require main prompt to be present for relative inserts.
                const replacementPrompt = structuredClone(prompt);
                replacementPrompt.content = '';
                promptCollection.add(this.preparePrompt(replacementPrompt));
            }
        });

        return promptCollection;
    }

    /**
     * Checks if a prompt should be triggered based on its injection triggers.
     * @param prompt The prompt to check.
     * @param generationType The type of generation to check against.
     * @returns True if the prompt should be triggered, false otherwise.
     */
    shouldTrigger(prompt: PromptDefinition | null, generationType: string): boolean {
        if (!Array.isArray(prompt?.injection_trigger)) return true;
        if (!prompt.injection_trigger.length) return true;
        return prompt.injection_trigger.includes(generationType);
    }

    /** Setter for messages property */
    setMessages(messages: MessageCollection) {
        this.messages = messages;
    }

    /** Set and process a finished chat completion object */
    setChatCompletion(chatCompletion: ChatCompletion) {
        const messages = chatCompletion.getMessages();

        this.setMessages(messages);
        this.populateTokenCounts(messages);
        this.overriddenPrompts = chatCompletion.getOverriddenPrompts();
    }

    /** Collects counts for the itemized prompt */
    populateTokenCounts(messages: MessageCollection) {
        const counts: Record<string, number> = (this.tokenCounts = {});
        messages.getCollection().forEach((message) => {
            counts[message.identifier as string] = message.getTokens();
        });

        this.tokenUsage = messages.getTokens();

        this.log('Updated token usage with ' + this.tokenUsage);
    }

    /** Write to console with prefix */
    log(output: unknown) {
        if (this.#isLoggingEnabled()) console.log('[PromptManager] ' + output);
    }
}
