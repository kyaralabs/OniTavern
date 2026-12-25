import { convertValueType } from './convertValueType.js';

/** @import { SlashCommandClosure } from './SlashCommandClosure.js' */
/** @import { UnnamedArguments } from './SlashCommand.js' */

export class SlashCommandScope {
    /** @type {string[]} */ variableNames = [];
    /** @type {import('../macros/variables.js').VariableMap} */ variables = {};
    /** @type {Record<string, string | number | SlashCommandClosure>} */ macros = {};
    /** @type {UnnamedArguments | undefined} */ #pipe;

    /** @param {SlashCommandScope | null} [parent] */
    constructor(parent) {
        this.parent = parent;
    }

    /** @returns {string[]} */
    get allVariableNames() {
        return [...new Set([...this.variableNames, ...(this.parent?.allVariableNames ?? [])])];
    }

    /** @returns {{key: string, value: string | number | SlashCommandClosure}[]} */
    get macroList() {
        return [
            ...Object.entries(this.macros).map(([key, value]) => ({ key, value })),
            ...(this.parent?.macroList ?? []),
        ];
    }

    /** @returns {UnnamedArguments | undefined} */
    get pipe() {
        return this.#pipe ?? this.parent?.pipe;
    }
    set pipe(value) {
        this.#pipe = value;
    }

    getCopy() {
        const scope = new SlashCommandScope(this.parent);
        scope.variableNames = [...this.variableNames];
        scope.variables = { ...this.variables };
        scope.macros = { ...this.macros };
        scope.#pipe = this.#pipe;
        return scope;
    }

    /**
     * @param {string} key
     * @param {string | number | SlashCommandClosure} value
     * @param {boolean} [overwrite]
     */
    setMacro(key, value, overwrite = true) {
        if (overwrite || !this.macroList.some((it) => it.key === key)) this.macros[key] = value;
    }

    /** @param {string} key */
    existsVariableInScope(key) {
        return Object.hasOwn(this.variables, key);
    }

    /**
     * @param {string} key
     * @returns {boolean | undefined}
     */
    existsVariable(key) {
        return this.existsVariableInScope(key) || this.parent?.existsVariable(key);
    }

    /**
     * @param {string} key
     * @param {UnnamedArguments} [value]
     */
    letVariable(key, value) {
        if (this.existsVariableInScope(key))
            throw new SlashCommandScopeVariableExistsError(`Variable named "${key}" already exists.`);
        this.variables[key] = value;
    }

    /** @param {string} key */
    #variablesFor(key) {
        /** @type {SlashCommandScope | null | undefined} */
        let scope = this;
        while (scope) {
            if (scope.existsVariableInScope(key)) return scope.variables;
            scope = scope.parent;
        }
        throw new SlashCommandScopeVariableNotFoundError(`No such variable: "${key}"`);
    }

    /**
     * @param {string} key
     * @param {UnnamedArguments | undefined} value
     * @param {string | number | null} [index]
     * @param {string | null} [type]
     */
    setVariable(key, value, index = null, type = null) {
        const variables = this.#variablesFor(key);
        if (index != null) {
            let item = variables[key];
            try {
                item = JSON.parse(item);
                const numIndex = Number(index);
                item[Number.isNaN(numIndex) ? index : numIndex] = convertValueType(value, type);
                item = JSON.stringify(item);
            } catch {
                item[index] = convertValueType(value, type);
            }
            variables[key] = item;
        } else {
            variables[key] = value;
        }
        return value;
    }

    /**
     * @param {string} key
     * @param {string | number | null} [index]
     */
    getVariable(key, index = null) {
        let value = this.#variablesFor(key)[key];
        if (index != null) {
            try {
                value = JSON.parse(value);
            } catch {
                // Plain strings also support indexing.
            }
            const numIndex = Number(index);
            value = value[Number.isNaN(numIndex) ? index : numIndex];
            if (typeof value === 'object') return JSON.stringify(value);
            return value ?? '';
        }
        return value?.trim?.() === '' || isNaN(Number(value)) ? value || '' : Number(value);
    }
}

export class SlashCommandScopeVariableExistsError extends Error {}

export class SlashCommandScopeVariableNotFoundError extends Error {}
