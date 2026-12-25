import type { CstNode } from 'chevrotain';
import type { MacroEnv } from './MacroEnv.types.ts';
import type { MacroCall } from './MacroCstWalker.ts';
import type { MacroFlags } from './MacroFlags.ts';

import { MACRO_IDENTIFIER_PATTERN } from './MacroLexer.ts';
import { isFalseBoolean, isTrueBoolean } from '../strings.ts';
import { MacroEngine } from './MacroEngine.ts';
import {
    createMacroRuntimeError,
    logMacroRegisterError,
    logMacroRegisterWarning,
    logMacroRuntimeWarning,
} from './MacroDiagnostics.ts';

/**
 * Enum of standard macro categories for grouping in documentation and autocomplete.
 * Extensions may use these or define custom category strings.
 */
export const MacroCategory = Object.freeze({
    /** Basic utilities and text manipulation (newline, noop, trim, reverse, comment) */
    UTILITY: 'utility',
    /** Randomization and dice rolling (random, pick, roll) */
    RANDOM: 'random',
    /** Participant names and name lists (user, char, group, notChar) */
    NAMES: 'names',
    /** Character card fields and persona (description, personality, scenario, mesExamples, persona) */
    CHARACTER: 'character',
    /** Chat history, messages, and swipes */
    CHAT: 'chat',
    /** Date, time, and duration macros */
    TIME: 'time',
    /** Local and global variable operations */
    VARIABLE: 'variable',
    /** Prompt templates for text completion (instruct sequences, system prompts, author's notes, context templates) */
    PROMPTS: 'prompts',
    /** Runtime application state (model, API, lastGenerationType, isMobile) */
    STATE: 'state',
    /** Macros that don't fit in any of the other categories, but don't really need/deserve their own */
    MISC: 'misc',
    /** Macros that are registered but not assigned to a category (any macro should have a category, so let the extension author know...) */
    UNCATEGORIZED: 'uncategorized',
});

/**
 * Enum of standard macro value types for type checking and documentation.
 * Used for both argument types and return types.
 */
export const MacroValueType = Object.freeze({
    /** String value of any kind */
    STRING: 'string',
    /** Integer value (natural number, no decimal spaces) */
    INTEGER: 'integer',
    /** Number value (decimal spaces allowed, includes integers values) */
    NUMBER: 'number',
    /** Boolean value (true/false, 1/0, yes/no, on/off) */
    BOOLEAN: 'boolean',
});

export type MacroValueType = (typeof MacroValueType)[keyof typeof MacroValueType];

const validTypes: readonly string[] = Object.values(MacroValueType);

export type MacroDefinitionOptions = {
    /** Alternative names for this macro. Each alias creates a lookup entry pointing to the same definition. */
    aliases?: MacroAliasDef[];
    /** Category for grouping in documentation/autocomplete. Use MacroCategory enum values or a custom string. */
    category?: string;
    /** Specifies the macro's unnamed positional arguments. Can be a number (all required) or an array of definitions (supports optional args). Optional args must be a suffix. */
    unnamedArgs?: number | MacroUnnamedArgDef[];
    /** Whether the macro allows a list of arguments (optional min and max values can be set). These arguments will be added AFTER the unnamed args. */
    list?: boolean | MacroListSpec;
    /** Whether the macro should be strict about its arguments. */
    strictArgs?: boolean;
    /** Add a description of what the macro does. */
    description?: string;
    /** Add a specific description of what the macro returns, if it is not obvious from the description. */
    returns?: string;
    /** The type(s) this macro returns. Defaults to string. */
    returnType?: MacroValueType | MacroValueType[];
    /** Override the auto-generated macro signature for display (must include curly braces, e.g. "{{macro::arg}}"). */
    displayOverride?: string;
    /** Example usage(s) shown in documentation (must include curly braces). */
    exampleUsage?: string | string[];
    /** If true, nested macros in arguments or scope are NOT resolved before calling the handler. The handler receives raw argument text and must call resolve() manually. Use sparingly - only for control-flow macros like {{if}}. */
    delayArgResolution?: boolean;
    /** The handler function for the macro. */
    handler: MacroHandler;
};

export type MacroAliasDef = {
    /** The alias name. */
    alias: string;
    /** Whether this alias appears in documentation/autocomplete. Defaults to true. */
    visible?: boolean;
};

export type MacroUnnamedArgDef = {
    name: string;
    /** Whether this argument is optional. Optional args must form a contiguous suffix (no required args after an optional). */
    optional?: boolean;
    /** Default value for optional args. ONLY meaningful when optional is true. Shown in docs/autocomplete. */
    defaultValue?: string;
    /** Single type or array of accepted types. */
    type?: MacroValueType | MacroValueType[];
    sampleValue?: string;
    description?: string;
};

export type MacroListSpec = {
    min?: number;
    max?: number;
};

/** Script variables can return raw values. The registry normalizes each result to text. */
export type MacroHandler = (context: MacroExecutionContext) => unknown;

export type MacroExecutionContext = {
    name: string;
    /** All unnamed arguments passed to the macro. If delayArgResolution is true, these contain raw (unresolved) text. */
    args: string[];
    /** Unnamed positional arguments (both required and optional, up to the defined count). */
    unnamedArgs: string[];
    /** List arguments (after unnamed args), or null if list is not enabled. */
    list: string[] | null;
    /** Reserved for future named argument support. */
    namedArgs: { [key: string]: string } | null;
    /** Macro execution flags that were applied to this macro invocation. */
    flags: MacroFlags;
    /** Whether this macro was invoked using scoped syntax (opening + closing tags). */
    isScoped: boolean;
    /** The inner macro content with nested macros resolved. */
    raw: string;
    /** The original full macro text including braces, before any resolution. */
    rawOriginal: string;
    /** The original arguments passed to the macro (always unresolved). */
    rawArgs: string[];
    env: MacroEnv;
    cstNode: CstNode;
    /** Range relative to the current evaluation context's text. */
    range: { startOffset: number; endOffset: number };
    /**
     * The offset of this macro in the original top-level document.
     * This combines the context's base offset with the local range. Use this for deterministic
     * seeding (e.g., in {{pick}}) to ensure identical macros at different positions produce different results.
     */
    globalOffset: number;
    /** Normalize function to use on unsure macro results to make sure they return strings as expected. */
    normalize: (value: unknown) => string;
    /** Trims scoped content with optional indentation dedent. Defaults to trimming indentation. */
    trimContent: (content: string, options?: { trimIndent?: boolean }) => string;
    /**
     * Evaluates macros in the given text using the same environment.
     * Use when delayArgResolution is true. By default, preserves the caller's globalOffset so nested
     * macros like {{pick}} maintain deterministic position-based behavior. Pass offsetDelta to add
     * an additional offset for uniqueness (e.g., to differentiate between multiple resolve calls).
     */
    resolve: (text: string, options?: { offsetDelta?: number }) => string;
    /**
     * Logs a runtime warning with automatic macro call context.
     * Use this to report issues in how the macro was invoked (e.g., invalid argument values, edge cases).
     */
    warn: (message: string, error?: unknown) => void;
};

export type MacroDefinition = {
    /** Primary macro name. */
    name: string;
    /** Parsed alias definitions for this macro. */
    aliases: MacroResolvedAlias[];
    category: string;
    /** Minimum number of unnamed args required (excludes optional args). */
    minArgs: number;
    /** Maximum number of unnamed args accepted (includes optional args). */
    maxArgs: number;
    /** Definitions for all unnamed positional arguments (required + optional). */
    unnamedArgDefs: MacroUnnamedArgDef[];
    list: { min: number; max: number | null } | null;
    strictArgs: boolean;
    description: string;
    returns: string | null;
    /** The type(s) this macro returns. */
    returnType: MacroValueType | MacroValueType[];
    /** Override for the auto-generated macro signature display. */
    displayOverride: string | null;
    /** Example usage strings for documentation. */
    exampleUsage: string[];
    /** If true, nested macros in arguments are NOT resolved before calling the handler. The handler receives raw argument text and must call resolve() manually. Use sparingly - only for control-flow macros like {{if}}. */
    delayArgResolution: boolean;
    handler: MacroHandler;
    source: MacroSource;
    /** If this is an alias, the primary macro name this is an alias of. Can also be used to check if this is an alias macro. */
    aliasOf: string | null;
    /** If this is an alias, whether this alias is visible in docs/autocomplete. */
    aliasVisible: boolean | null;
};

export type MacroResolvedAlias = {
    /** The alias name. */
    alias: string;
    /** Whether this alias is visible in documentation/autocomplete. */
    visible: boolean;
};

export type MacroSource = {
    /** Source identifier (extension name or script path) */
    name: string;
    /** True if registered from an extension */
    isExtension: boolean;
};

class MacroRegistry {
    #macros: Map<string, MacroDefinition> = new Map();

    /** Keep each built-in definition's source label when a bundler combines the modules. */
    registerFrom(sourceName: string): (name: string, options: MacroDefinitionOptions) => MacroDefinition | null {
        return (name, options) => this.registerMacro(name, options, sourceName);
    }

    /**
     * Registers a macro with the registry.
     * Errors during registration are caught and logged, the macro will not be registered, and the function returns null.
     * @param name Macro name (identifier).
     * @param options Macro registration options including handler and metadata.
     * @param sourceName Source label for a shared built-in definition.
     * @returns The registered definition, or null if registration failed.
     */
    registerMacro(name: string, options: MacroDefinitionOptions, sourceName?: string): MacroDefinition | null {
        // Extract name early for error logging
        name = typeof name === 'string' ? name.trim() : String(name);

        try {
            const source = sourceName ? { name: sourceName, isExtension: false } : detectMacroSource();
            const definition = this.buildMacroDefFromOptions(name, options, { source });

            // Register the primary macro
            this.#registerMacroEntry(name, definition);

            // Register alias entries pointing to the same definition
            for (const { alias, visible } of definition.aliases) {
                this.#registerMacroEntry(alias, definition, { primaryMacroName: name, aliasVisible: visible });
            }

            return definition;
        } catch (error) {
            logMacroRegisterError({
                message: `Failed to register macro "${name}". The macro will not be available.`,
                macroName: name,
                error,
            });
            return null;
        }
    }

    /**
     * Registers an alias for an existing macro.
     * The alias will point to the same handler and metadata as the original macro.
     * Errors during registration are caught and logged, the alias will not be registered, and the function returns false.
     * @param targetMacroName The name of the existing macro to create an alias for.
     * @param aliasName The alias name (identifier).
     * @param options Alias registration options.
     * @returns True if the alias was registered successfully, false if registration failed.
     */
    registerMacroAlias(
        targetMacroName: string,
        aliasName: string,
        {
            visible = true,
        }: {
            /** Whether this alias appears in documentation/autocomplete. */
            visible?: boolean;
        } = {},
    ): boolean {
        // Extract names early for error logging
        targetMacroName = typeof targetMacroName === 'string' ? targetMacroName.trim() : String(targetMacroName);
        aliasName = typeof aliasName === 'string' ? aliasName.trim() : String(aliasName);

        try {
            // Validate alias name
            if (!isIdentifierValid(aliasName)) {
                throw new Error(
                    `Alias name "${aliasName}" is invalid. Must start with a letter, followed by alphanumeric characters or hyphens.`,
                );
            }

            // Check that alias is not the same as target (case insensitive)
            if (aliasName.toLowerCase() === targetMacroName.toLowerCase()) {
                throw new Error(
                    `Alias name "${aliasName}" cannot be the same as the target macro name (case insensitive).`,
                );
            }

            // Check that target macro exists
            const targetDefinition = this.getMacro(targetMacroName);
            if (!targetDefinition) {
                throw new Error(`Target macro "${targetMacroName}" is not registered.`);
            }

            // Get the primary definition (in case target is itself an alias)
            const primaryDefinition = targetDefinition.aliasOf
                ? this.getMacro(targetDefinition.aliasOf)
                : targetDefinition;
            if (!primaryDefinition) {
                throw new Error(`Could not resolve primary definition for target macro "${targetMacroName}".`);
            }

            // Create alias definition with source detection
            const aliasDefinition = {
                ...primaryDefinition,
                source: detectMacroSource(),
            };

            // Register the alias using the shared utility
            this.#registerMacroEntry(aliasName, aliasDefinition, {
                primaryMacroName: primaryDefinition.name,
                aliasVisible: visible,
            });

            return true;
        } catch (error) {
            logMacroRegisterError({
                message: `Failed to register alias "${aliasName}" for macro "${targetMacroName}". The alias will not be available.`,
                macroName: aliasName,
                error,
            });
            return false;
        }
    }

    /**
     * Shared utility for registering macro entries (primary or alias).
     * @param name The registration name (primary macro or alias).
     * @param definition The definition to register.
     * @param options Options for alias registration.
     */
    #registerMacroEntry(
        name: string,
        definition: MacroDefinition,
        {
            primaryMacroName = null,
            aliasVisible = null,
        }: {
            /** For aliases, the primary macro name. */
            primaryMacroName?: string | null;
            /** For aliases, visibility flag. */
            aliasVisible?: boolean | null;
        } = {},
    ) {
        const nameKey = name.toLowerCase();

        if (this.#macros.has(nameKey)) {
            const warningType = primaryMacroName
                ? `Alias "${name}" for macro "${primaryMacroName}"`
                : `Macro "${name}"`;
            const warningMessage = primaryMacroName
                ? 'overwrites an existing macro.'
                : 'is already registered and will be overwritten.';
            logMacroRegisterWarning({
                macroName: primaryMacroName || name,
                message: `${warningType} ${warningMessage}`,
            });
        }

        const entry: MacroDefinition = primaryMacroName
            ? {
                  ...definition,
                  name: name, // The lookup name is the alias (preserves original casing for display)
                  aliasOf: primaryMacroName,
                  aliasVisible: aliasVisible,
              }
            : definition;

        this.#macros.set(nameKey, entry);
    }

    /**
     * Unregisters a macro.
     * @param name Macro name (identifier).
     * @returns True if a macro was removed.
     */
    unregisterMacro(name: string): boolean {
        if (typeof name !== 'string' || !name.trim()) throw new Error('Macro name must be a non-empty string');
        name = name.trim();
        return this.#macros.delete(name.toLowerCase());
    }

    /**
     * Checks whether a macro with the given name is registered.
     * @param name Macro name (identifier).
     */
    hasMacro(name: string): boolean {
        if (typeof name !== 'string' || !name.trim()) return false;
        name = name.trim();
        return this.#macros.has(name.toLowerCase());
    }

    /**
     * Returns the macro definition for a given name.
     * @param name Macro name (identifier).
     */
    getMacro(name: string): MacroDefinition | undefined {
        if (typeof name !== 'string' || !name.trim()) return undefined;
        name = name.trim();
        return this.#macros.get(name.toLowerCase());
    }

    /**
     * Returns the primary (non-alias) definition for a macro.
     * If given an alias name, returns the primary definition it points to.
     * @param name Macro name or alias.
     */
    getPrimaryMacro(name: string): MacroDefinition | undefined {
        const def = this.getMacro(name);
        if (!def) return undefined;
        return def.aliasOf ? this.getMacro(def.aliasOf) : def;
    }

    /**
     * Returns an array of all registered macros.
     * @param options Filter options.
     */
    getAllMacros({
        excludeAliases = false,
        excludeHiddenAliases = false,
    }: {
        /** If true, excludes alias entries (only returns primary definitions). */
        excludeAliases?: boolean;
        /** If true, excludes alias entries where visible=false. */
        excludeHiddenAliases?: boolean;
    } = {}): MacroDefinition[] {
        let macros = Array.from(this.#macros.values());
        if (excludeAliases) {
            macros = macros.filter((m) => !m.aliasOf);
        } else if (excludeHiddenAliases) {
            macros = macros.filter((m) => !m.aliasOf || m.aliasVisible !== false);
        }
        return macros;
    }

    /**
     * Executes a macro for a given call.
     * @param call Macro call information.
     * @param options Additional options.
     */
    executeMacro(
        call: MacroCall,
        {
            defOverride,
        }: {
            /** Override the macro definition. */
            defOverride?: MacroDefinition | null;
        } = {},
    ): string {
        const name = call.name;
        const def = defOverride || this.getMacro(name);
        if (!def) {
            throw new Error(`Macro "${name}" is not registered`);
        }

        const args = Array.isArray(call.args) ? call.args : [];

        if (!isArgsValid(def, args)) {
            const expectedMin = def.list ? def.minArgs + def.list.min : def.minArgs;
            const expectedMax =
                def.list && def.list.max !== null ? def.maxArgs + def.list.max : def.list ? null : def.maxArgs;

            const expectation = (() => {
                if (expectedMax !== null && expectedMax !== expectedMin)
                    return `between ${expectedMin} and ${expectedMax}`;
                if (expectedMax !== null && expectedMax === expectedMin) return `${expectedMin}`;
                return `at least ${expectedMin}`;
            })();

            const message = `Macro "${def.name}" called with ${args.length} unnamed arguments but expects ${expectation}.`;
            if (def.strictArgs) {
                throw createMacroRuntimeError({ message, call, def });
            }
            logMacroRuntimeWarning({ message, call, def });
        }

        // Compute unnamed args (required + optional, up to maxArgs)
        const unnamedArgsCount = Math.min(args.length, def.maxArgs);
        const unnamedArgsValues = args.slice(0, unnamedArgsCount);
        const listValues = !def.list ? null : args.length > def.maxArgs ? args.slice(def.maxArgs) : [];

        // Perform best-effort type validation for documented positional arguments.
        // This can throw an error if the arguments are invalid.
        validateArgTypes(call, def, unnamedArgsValues);

        const namedArgs = null;

        const executionContext: MacroExecutionContext = {
            name: def.name,
            args,
            unnamedArgs: unnamedArgsValues,
            list: listValues,
            namedArgs,
            flags: call.flags,
            isScoped: call.isScoped,
            raw: call.rawInner,
            rawOriginal: call.rawWithBraces,
            rawArgs: call.rawArgs,
            env: call.env,
            cstNode: call.cstNode,
            range: call.range,
            globalOffset: call.globalOffset,
            normalize: MacroEngine.normalizeMacroResult.bind(MacroEngine),
            trimContent: MacroEngine.trimScopedContent.bind(MacroEngine),
            resolve: (text, { offsetDelta = 0 } = {}) =>
                MacroEngine.evaluate(text, call.env, {
                    contextOffset: call.globalOffset + offsetDelta,
                }),
            warn: (message, error = undefined) => logMacroRuntimeWarning({ message, call, def, error }),
        };

        const result = def.handler(executionContext);
        return executionContext.normalize(result);
    }

    /**
     * Builds a MacroDefinition from MacroDefinitionOptions.
     *
     * This is the core logic building the actual registered macro from an options object
     * that has nearly everything as optional args.
     *
     * The options object is highly flexible and allows defining all aspects of a macro
     * through optional properties. This method processes and validates the options to
     * create a proper MacroDefinition that can be registered with the engine.
     *
     * Validation includes checking for required fields, validating argument definitions,
     * and ensuring the handler function is callable.
     * It throws errors for invalid configurations.
     * @param name Macro name (identifier).
     * @param options Macro definition options.
     * @param buildOptions Additional options for building.
     * @returns The built macro definition.
     * @throws If validation fails.
     */
    buildMacroDefFromOptions(
        name: string,
        options: MacroDefinitionOptions,
        {
            source,
        }: {
            /** Source information. Defaults to dynamic source. */
            source?: MacroSource;
        } = {},
    ): MacroDefinition {
        name = typeof name === 'string' ? name.trim() : String(name);

        if (!isIdentifierValid(name))
            throw new Error(
                `Macro name "${name}" is invalid. Must start with a letter, followed by alphanumeric characters or hyphens.`,
            );
        if (!options || typeof options !== 'object')
            throw new Error(`Macro "${name}" options must be a non-null object.`);

        const {
            aliases: rawAliases,
            category: rawCategory,
            unnamedArgs: rawUnnamedArgs,
            list: rawList,
            strictArgs: rawStrictArgs,
            description: rawDescription,
            returns: rawReturns,
            returnType: rawReturnType,
            displayOverride: rawDisplayOverride,
            exampleUsage: rawExampleUsage,
            delayArgResolution: rawDelayArgResolution,
            handler,
        } = options;

        if (typeof handler !== 'function') throw new Error(`Macro "${name}" options.handler must be a function.`);

        const aliases: MacroResolvedAlias[] = [];
        if (rawAliases !== undefined && rawAliases !== null) {
            if (!Array.isArray(rawAliases)) throw new Error(`Macro "${name}" options.aliases must be an array.`);
            for (const [i, aliasDef] of rawAliases.entries()) {
                if (!aliasDef || typeof aliasDef !== 'object')
                    throw new Error(`Macro "${name}" options.aliases[${i}] must be an object.`);
                if (typeof aliasDef.alias !== 'string' || !aliasDef.alias.trim())
                    throw new Error(`Macro "${name}" options.aliases[${i}].alias must be a non-empty string.`);
                const aliasName = aliasDef.alias.trim();
                if (!isIdentifierValid(aliasName))
                    throw new Error(
                        `Macro "${name}" options.aliases[${i}].alias "${aliasName}" is invalid. Must start with a letter, followed by word chars or hyphens.`,
                    );
                if (aliasName.toLowerCase() === name.toLowerCase())
                    throw new Error(
                        `Macro "${name}" options.aliases[${i}].alias cannot be the same as the macro name (insensitive).`,
                    );
                const visible = aliasDef.visible !== false;
                aliases.push({ alias: aliasName, visible });
            }
        }

        let category: string = MacroCategory.UNCATEGORIZED;
        if (typeof rawCategory === 'string' && rawCategory.trim()) {
            category = rawCategory.trim();
        }

        let minArgs = 0;
        let maxArgs = 0;

        let unnamedArgDefs: MacroUnnamedArgDef[] = [];
        if (rawUnnamedArgs !== undefined) {
            if (Array.isArray(rawUnnamedArgs)) {
                let foundOptional = false;
                unnamedArgDefs = rawUnnamedArgs.map((def, index) => {
                    if (!def || typeof def !== 'object')
                        throw new Error(
                            `Macro "${name}" options.unnamedArgs[${index}] must be an object when using argument definitions.`,
                        );
                    if (typeof def.name !== 'string' || !def.name.trim())
                        throw new Error(
                            `Macro "${name}" options.unnamedArgs[${index}].name must be a non-empty string when using argument definitions.`,
                        );

                    if (foundOptional && !def.optional) {
                        throw new Error(
                            `Macro "${name}" options.unnamedArgs[${index}] is required but follows an optional argument. Optional args must be a suffix.`,
                        );
                    }
                    if (def.optional) foundOptional = true;

                    const normalized = {
                        name: def.name.trim(),
                        optional: def.optional || false,
                        defaultValue: def.defaultValue?.trim(),
                        type: Array.isArray(def.type) && def.type.length === 0 ? 'string' : (def.type ?? 'string'),
                        sampleValue: def.sampleValue?.trim(),
                        description: typeof def.description === 'string' ? def.description : undefined,
                    } satisfies MacroUnnamedArgDef;

                    const type = Array.isArray(normalized.type) ? normalized.type : [normalized.type];
                    if (type.some((t) => !validTypes.includes(t))) {
                        throw new Error(
                            `Macro "${name}" options.unnamedArgs[${index}].type must be one of "string", "integer", "number", or "boolean" when provided.`,
                        );
                    }

                    return normalized;
                });

                maxArgs = unnamedArgDefs.length;
                minArgs = unnamedArgDefs.findIndex((d) => d.optional);
                if (minArgs === -1) minArgs = maxArgs;
            } else if (typeof rawUnnamedArgs === 'number') {
                if (!Number.isInteger(rawUnnamedArgs) || rawUnnamedArgs < 0) {
                    throw new Error(
                        `Macro "${name}" options.unnamedArgs must be a non-negative integer when provided.`,
                    );
                }
                minArgs = rawUnnamedArgs;
                maxArgs = rawUnnamedArgs;
                unnamedArgDefs = Array.from({ length: rawUnnamedArgs }, (_, i) => ({
                    name: `arg${i + 1}`,
                    optional: false,
                    type: 'string',
                    sampleValue: `arg${i + 1}`,
                }));
            } else {
                throw new Error(
                    `Macro "${name}" options.unnamedArgs must be a non-negative integer or an array of argument definitions when provided.`,
                );
            }
        }

        let list: { min: number; max: number | null } | null = null;
        if (rawList !== undefined) {
            if (typeof rawList === 'boolean') {
                list = rawList ? { min: 0, max: null } : null;
            } else if (typeof rawList === 'object' && rawList !== null) {
                if (typeof rawList.min !== 'number' || rawList.min < 0)
                    throw new Error(`Macro "${name}" options.list.min must be a non-negative integer when provided.`);
                if (rawList.max !== undefined && typeof rawList.max !== 'number')
                    throw new Error(`Macro "${name}" options.list.max must be a number when provided.`);
                if (rawList.max !== undefined && rawList.max < rawList.min)
                    throw new Error(
                        `Macro "${name}" options.list.max must be greater than or equal to options.list.min.`,
                    );
                list = { min: rawList.min, max: rawList.max ?? null };
            } else {
                throw new Error(
                    `Macro "${name}" options.list must be a boolean or an object with numeric min/max when provided.`,
                );
            }
        }

        let strictArgs = true;
        if (rawStrictArgs !== undefined) {
            if (typeof rawStrictArgs !== 'boolean')
                throw new Error(`Macro "${name}" options.strictArgs must be a boolean when provided.`);
            strictArgs = rawStrictArgs;
        }

        let description = '<no description>';
        if (rawDescription !== undefined) {
            if (typeof rawDescription !== 'string')
                throw new Error(`Macro "${name}" options.description must be a string when provided.`);
            description = rawDescription;
        }

        let returns = null;
        if (rawReturns !== undefined && rawReturns !== null) {
            if (typeof rawReturns !== 'string')
                throw new Error(`Macro "${name}" options.returns must be a string when provided.`);
            returns = rawReturns || '<empty string>';
        }

        let returnType: MacroValueType | MacroValueType[] = 'string';
        if (rawReturnType !== undefined && rawReturnType !== null) {
            returnType = Array.isArray(rawReturnType) && rawReturnType.length === 0 ? 'string' : rawReturnType;
            const typesToValidate = Array.isArray(returnType) ? returnType : [returnType];
            if (typesToValidate.some((t) => !validTypes.includes(t))) {
                throw new Error(
                    `Macro "${name}" options.returnType must be one of "string", "integer", "number", or "boolean" (or an array of these) when provided.`,
                );
            }
        }

        let displayOverride = null;
        if (rawDisplayOverride !== undefined && rawDisplayOverride !== null) {
            if (typeof rawDisplayOverride !== 'string')
                throw new Error(`Macro "${name}" options.displayOverride must be a string when provided.`);
            displayOverride = rawDisplayOverride.trim();
            if (displayOverride && !displayOverride.startsWith('{{')) {
                logMacroRegisterWarning({
                    macroName: name,
                    message: `Macro "${name}" options.displayOverride should include curly braces. Auto-wrapping.`,
                });
                displayOverride = `{{${displayOverride}}}`;
            }
        }

        const exampleUsage: string[] = [];
        if (rawExampleUsage !== undefined && rawExampleUsage !== null) {
            const examples = Array.isArray(rawExampleUsage) ? rawExampleUsage : [rawExampleUsage];
            for (const [i, ex] of examples.entries()) {
                if (typeof ex !== 'string')
                    throw new Error(`Macro "${name}" options.exampleUsage[${i}] must be a string.`);
                let trimmed = ex.trim();
                if (trimmed && !trimmed.startsWith('{{')) {
                    logMacroRegisterWarning({
                        macroName: name,
                        message: `Macro "${name}" options.exampleUsage[${i}] should include curly braces. Auto-wrapping.`,
                    });
                    trimmed = `{{${trimmed}}}`;
                }
                if (trimmed) exampleUsage.push(trimmed);
            }
        }

        let delayArgResolution = false;
        if (rawDelayArgResolution !== undefined) {
            if (typeof rawDelayArgResolution !== 'boolean')
                throw new Error(`Macro "${name}" options.delayArgResolution must be a boolean when provided.`);
            delayArgResolution = rawDelayArgResolution;
        }

        const definition: MacroDefinition = {
            name: name,
            aliases,
            category,
            minArgs,
            maxArgs,
            unnamedArgDefs,
            list,
            strictArgs,
            description,
            returns,
            returnType,
            displayOverride,
            exampleUsage,
            delayArgResolution,
            handler,
            source: source ?? { name: 'dynamic', isExtension: false },
            aliasOf: null,
            aliasVisible: null,
        };

        return definition;
    }
}

const registry = new MacroRegistry();
export { registry as MacroRegistry };

/**
 * Validates a macro identifier.
 * @param name The macro identifier to validate.
 * @returns True if the identifier is valid, false otherwise.
 */
function isIdentifierValid(name: string): boolean {
    if (typeof name !== 'string' || !name.trim()) return false;
    if (name === '//') return true;
    return MACRO_IDENTIFIER_PATTERN.test(name);
}

/**
 * Validates the arguments for a macro definition.
 * Supports required args (minArgs), optional args (up to maxArgs), and list tail.
 * @param def Macro definition.
 * @param args Arguments to validate.
 * @returns True if the arguments are valid, false otherwise.
 */
function isArgsValid(def: MacroDefinition, args: string[]): boolean {
    // Without list: args must be between minArgs and maxArgs (inclusive)
    if (def.list === null) {
        return args.length >= def.minArgs && args.length <= def.maxArgs;
    }

    // With list: args must be at least minArgs + list.min
    const minRequired = def.minArgs + def.list.min;
    if (args.length < minRequired) return false;

    // List items are everything after maxArgs positional slots
    const listCount = Math.max(0, args.length - def.maxArgs);
    if (def.list.max !== null && listCount > def.list.max) return false;

    return true;
}

/**
 * Performs type validation for unnamed positional arguments using the metadata
 * defined on the macro definition. When strictArgs is true, invalid argument
 * types cause an error to be thrown. When strictArgs is false, only warnings
 * are logged and execution continues.
 */
function validateArgTypes(call: MacroCall, def: MacroDefinition, unnamedArgs: string[]) {
    if (def.unnamedArgDefs.length === 0) return;

    const defs = def.unnamedArgDefs;
    const count = Math.min(defs.length, unnamedArgs.length);
    for (let i = 0; i < count; i++) {
        const argDef = defs[i];
        const value = unnamedArgs[i];
        if (!argDef || !argDef.type || typeof value !== 'string') {
            // Misconfigured macro definition: always surface as an error.
            throw new Error(`Macro "${call.name}" (position ${i + 1}) has invalid definition or type.`);
        }

        const types = Array.isArray(argDef.type) ? argDef.type : [argDef.type];
        if (!types.some((type) => isValueOfType(value, type))) {
            const argName = argDef.name || `Argument ${i + 1}`;
            const optionalLabel = argDef.optional ? ' (optional)' : '';
            const message = `Macro "${call.name}" (position ${i + 1}${optionalLabel}) argument "${argName}" expected type ${argDef.type} but got value "${value}".`;
            if (def.strictArgs) {
                throw createMacroRuntimeError({ message, call, def: def });
            }
            logMacroRuntimeWarning({ message, call, def: def });
        }
    }
}

/** Checks whether a string value conforms to the given macro argument type. */
function isValueOfType(value: string, type: MacroValueType): boolean {
    const trimmed = value.trim();

    if (type === 'string') {
        return true;
    }
    if (type === 'integer') {
        return /^-?\d+$/.test(trimmed);
    }
    if (type === 'number') {
        const n = Number(trimmed);
        return Number.isFinite(n);
    }
    if (type === 'boolean') {
        return isTrueBoolean(trimmed) || isFalseBoolean(trimmed);
    }

    // Unknown type: treat it as invalid.
    return false;
}

/**
 * Page scripts and extensions still register from their own files. Match the
 * caller's path so minifying the registry cannot change a macro's source.
 */
function detectMacroSource(): MacroSource {
    const stack = new Error().stack ?? '';
    const extension = stack.match(/\/scripts\/extensions\/([^/\n]+)\//);
    if (extension) return { name: extension[1], isExtension: true };

    const script = stack.match(/\/(scripts\/[^/\n]+\.js)/);
    return { name: script?.[1] ?? 'unknown', isExtension: false };
}
