export const DEFAULT_ORDER = 100;

/**
 * @enum {number}
 */
export const INJECTION_POSITION = {
    RELATIVE: 0,
    ABSOLUTE: 1,
};

/**
 * Represents a prompt.
 */
export class Prompt {
    /**
     * Indicates if the prompt is enabled.
     * @type {boolean|undefined}
     */
    enabled;

    /**
     * Unique identifier for the prompt.
     * @type {string|undefined}
     */
    identifier;

    /**
     * Role of the prompt, e.g., 'system', 'user', etc.
     * @type {string|undefined}
     */
    role;

    /**
     * Content of the prompt.
     * @type {string|undefined}
     */
    content;

    /**
     * Display name of the prompt.
     * @type {string|undefined}
     */
    name;

    /**
     * Indicates if the prompt is a system prompt.
     * @type {boolean|undefined}
     */
    system_prompt;

    /**
     * Position of the prompt in the prompt list.
     * @type {string|number|false|undefined}
     */
    position;

    /**
     * Inject position of the prompt (relative = 0 or in-chat = 1)
     * @type {number|undefined}
     */
    injection_position;

    /**
     * Depth of the prompt in the chat.
     * @type {number|undefined}
     */
    injection_depth;

    /**
     * Order of the prompt in the chat.
     * @type {number}
     */
    injection_order;

    /**
     * Indicates if the prompt should not be overridden.
     * @type {boolean|undefined}
     */
    forbid_overrides;

    /**
     * Prompt is added by an extension.
     * @type {boolean}
     */
    extension;

    /**
     * A list of generation type triggers for the prompt injection.
     * @type {string[]}
     */
    injection_trigger;

    /**
     * Indicates if the prompt is a marker prompt.
     * @type {boolean|undefined}
     */
    marker;

    /**
     * Create a new Prompt instance.
     *
     * @param {Object} [param0] - Object containing the properties of the prompt.
     * @param {string} [param0.identifier] - The unique identifier of the prompt.
     * @param {string} [param0.role] - The role associated with the prompt.
     * @param {string} [param0.content] - The content of the prompt.
     * @param {string} [param0.name] - The name of the prompt.
     * @param {boolean} [param0.system_prompt] - Indicates if the prompt is a system prompt.
     * @param {string|number|false} [param0.position] - The position of the prompt in the prompt list.
     * @param {number} [param0.injection_position] - The insert position of the prompt.
     * @param {number} [param0.injection_depth] - The depth of the prompt in the chat.
     * @param {number} [param0.injection_order] - The order of the prompt in the chat.
     * @param {string[]} [param0.injection_trigger] - The generation type trigger for the prompt injection.
     * @param {boolean} [param0.forbid_overrides] - Indicates if the prompt should not be overridden.
     * @param {boolean} [param0.extension] - Prompt is added by an extension.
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
    /**
     * List of Prompts in the collection.
     * @type {Prompt[]}
     */
    collection = [];

    /**
     * List of identifiers of prompts that have been overridden.
     * @type {string[]}
     */
    overriddenPrompts = [];

    /**
     * Create a new PromptCollection instance.
     *
     * @param {...Prompt} prompts - An array of Prompt instances.
     */
    constructor(...prompts) {
        this.add(...prompts);
    }

    /**
     * Checks if the provided instances are of the Prompt class.
     *
     * @param {...Prompt} prompts - Instances to check.
     * @throws Will throw an error if one or more instances are not of the Prompt class.
     */
    checkPromptInstance(...prompts) {
        for (let prompt of prompts) {
            if (!(prompt instanceof Prompt)) {
                throw new Error('Only Prompt instances can be added to PromptCollection');
            }
        }
    }

    /**
     * Adds new Prompt instances to the collection.
     *
     * @param {...Prompt} prompts - An array of Prompt instances.
     */
    add(...prompts) {
        this.checkPromptInstance(...prompts);
        this.collection.push(...prompts);
    }

    /**
     * Sets a Prompt instance at a specific position in the collection.
     *
     * @param {Prompt} prompt - The Prompt instance to set.
     * @param {number} position - The position in the collection to set the Prompt instance.
     */
    set(prompt, position) {
        this.checkPromptInstance(prompt);
        this.collection[position] = prompt;
    }

    /**
     * Retrieves a Prompt instance from the collection by its identifier.
     *
     * @param {string} identifier - The identifier of the Prompt instance to retrieve.
     * @returns {Prompt|undefined} The Prompt instance with the provided identifier, or undefined if not found.
     */
    get(identifier) {
        return this.collection.find((prompt) => prompt.identifier === identifier);
    }

    /**
     * Retrieves the index of a Prompt instance in the collection by its identifier.
     *
     * @param {string} identifier - The identifier of the Prompt instance to find.
     * @returns {number} The index of the Prompt instance in the collection, or -1 if not found.
     */
    index(identifier) {
        return this.collection.findIndex((prompt) => prompt.identifier === identifier);
    }

    /**
     * Checks if a Prompt instance exists in the collection by its identifier.
     *
     * @param {string} identifier - The identifier of the Prompt instance to check.
     * @returns {boolean} true if the Prompt instance exists in the collection, false otherwise.
     */
    has(identifier) {
        return this.index(identifier) !== -1;
    }

    /**
     * Overrides a prompt at a specific position in the collection.
     *
     * @param {Prompt} prompt - The Prompt instance to override.
     * @param {number} position - The position in the collection to override the Prompt instance.
     */
    override(prompt, position) {
        this.set(prompt, position);
        this.overriddenPrompts.push(/** @type {string} */ (prompt.identifier));
    }
}

/**
 * @typedef {{id: string|number, name?: string, group?: {members: string[]}}} ActiveCharacter
 * @typedef {{identifier: string, enabled: boolean}} PromptOrderEntry
 * @typedef {Partial<Prompt> & {identifier: string}} PromptDefinition
 * @typedef {object} PromptSettings
 * @property {PromptDefinition[]} prompts
 * @property {{character_id: string|number, order: PromptOrderEntry[]}[]} prompt_order
 * @property {number} names_behavior
 * @property {number|string} openai_max_context
 * @property {number} openai_max_tokens
 */

/**
 * The prompt order, substitutions and counts shared by generation and the inspector.
 * The manager can change the active character or replace the settings between builds.
 */
export class CompletionPrompts {
    #substituteParams;
    #isLoggingEnabled;

    /**
     * @param {PromptSettings} settings
     * @param {ActiveCharacter|null} activeCharacter
     * @param {(text?: string, values?: {original?: string, groupOverride?: string}) => string} substituteParams
     */
    constructor(settings, activeCharacter, substituteParams, isLoggingEnabled = () => false) {
        this.serviceSettings = settings;
        this.activeCharacter = activeCharacter;
        this.#substituteParams = substituteParams;
        this.#isLoggingEnabled = isLoggingEnabled;
        /** @type {string[]} */
        this.overriddenPrompts = [];
        this.messages = null;
        /** @type {Record<string, number>} */
        this.tokenCounts = {};
        this.tokenUsage = 0;
        this.error = null;
    }

    /** @param {string} identifier */
    isPromptDisabledForActiveCharacter(identifier) {
        const promptOrderEntry = this.getPromptOrderEntry(this.activeCharacter, identifier);
        if (promptOrderEntry) return !promptOrderEntry.enabled;
        return false;
    }

    /**
     * Get a list of group characters, regardless of whether they are active or not.
     *
     * @returns {string[]}
     */
    getActiveGroupCharacters() {
        // ToDo: Ideally, this should return the actual characters.
        return (this.activeCharacter?.group?.members || []).map(
            (member) => member && member.substring(0, member.lastIndexOf('.')),
        );
    }

    /**
     * Get the order of prompts for a specific character. If no character is specified or the character doesn't have a prompt list, an empty array is returned.
     * @param {ActiveCharacter|null} character - The character to get the prompt list for.
     * @returns {PromptOrderEntry[]} The prompt list for the character, or an empty array.
     */
    getPromptOrderForCharacter(character) {
        return !character
            ? []
            : (this.serviceSettings.prompt_order.find((list) => String(list.character_id) === String(character.id))
                  ?.order ?? []);
    }

    /**
     * Searches for a prompt list entry for a given character and identifier.
     * @param {ActiveCharacter|null} character - Character object
     * @param {string} identifier - Identifier of the prompt list entry
     * @returns {PromptOrderEntry|null} The prompt list entry object, or null if not found
     */
    getPromptOrderEntry(character, identifier) {
        return this.getPromptOrderForCharacter(character).find((entry) => entry.identifier === identifier) ?? null;
    }

    /**
     * Finds and returns a prompt by its identifier.
     * @param {string} identifier - Identifier of the prompt
     * @returns {PromptDefinition|null} The prompt object, or null if not found
     */
    getPromptById(identifier) {
        return this.serviceSettings.prompts.find((item) => item && item.identifier === identifier) ?? null;
    }

    /**
     * Enriches a generic object, creating a new prompt object in the process
     *
     * @param {Partial<Prompt>} prompt - Prompt object
     * @param {string|null} [original]
     * @returns {Prompt} An object with "role" and "content" properties
     */
    preparePrompt(prompt, original = null) {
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
     *
     * @param {string} name
     * @returns {boolean}
     */
    isValidName(name) {
        const regex = /^[a-zA-Z0-9_]{1,64}$/;

        return regex.test(name);
    }

    /** @param {string} name */
    sanitizeName(name) {
        return name.replace(/[^a-zA-Z0-9_]/g, '_').substring(0, 64);
    }

    /**
     * Returns a full list of prompts whose content markers have been substituted.
     * @param {string} generationType - The type of generation, e.g., 'continue' or 'quiet'.
     * @returns {PromptCollection} A PromptCollection object
     */
    getPromptCollection(generationType) {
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
     * @param {PromptDefinition|null} prompt - The prompt to check.
     * @param {string} generationType - The type of generation to check against.
     * @returns {boolean} True if the prompt should be triggered, false otherwise.
     */
    shouldTrigger(prompt, generationType) {
        if (!Array.isArray(prompt?.injection_trigger)) return true;
        if (!prompt.injection_trigger.length) return true;
        return prompt.injection_trigger.includes(generationType);
    }

    /**
     * Setter for messages property
     *
     * @param {import('./chat-completion-messages.js').MessageCollection} messages
     */
    setMessages(messages) {
        this.messages = messages;
    }

    /**
     * Set and process a finished chat completion object
     *
     * @param {import('./chat-completion-messages.js').ChatCompletion} chatCompletion
     */
    setChatCompletion(chatCompletion) {
        const messages = chatCompletion.getMessages();

        this.setMessages(messages);
        this.populateTokenCounts(messages);
        this.overriddenPrompts = chatCompletion.getOverriddenPrompts();
    }

    /**
     * Collects counts for the itemized prompt
     *
     * @param {import('./chat-completion-messages.js').MessageCollection} messages
     */
    populateTokenCounts(messages) {
        /** @type {Record<string, number>} */
        const counts = (this.tokenCounts = {});
        messages.getCollection().forEach((message) => {
            counts[/** @type {string} */ (message.identifier)] = message.getTokens();
        });

        this.tokenUsage = messages.getTokens();

        this.log('Updated token usage with ' + this.tokenUsage);
    }

    /**
     * Write to console with prefix
     *
     * @param {unknown} output
     */
    log(output) {
        if (this.#isLoggingEnabled()) console.log('[PromptManager] ' + output);
    }
}
