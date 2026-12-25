import { convertValueType } from './convertValueType.ts';

import type { VariableMap } from '../macros/variables.ts';
import type { SlashCommandClosure } from './SlashCommandClosure.ts';
import type { UnnamedArguments } from './SlashCommand.ts';

export class SlashCommandScope {
    declare parent: SlashCommandScope | null | undefined;
    variableNames: string[] = [];
    variables: VariableMap = {};
    macros: Record<string, string | number | SlashCommandClosure> = {};
    #pipe: UnnamedArguments | undefined;

    constructor(parent?: SlashCommandScope | null) {
        this.parent = parent;
    }

    get allVariableNames(): string[] {
        return [...new Set([...this.variableNames, ...(this.parent?.allVariableNames ?? [])])];
    }

    get macroList(): { key: string; value: string | number | SlashCommandClosure }[] {
        return [
            ...Object.entries(this.macros).map(([key, value]) => ({ key, value })),
            ...(this.parent?.macroList ?? []),
        ];
    }

    get pipe(): UnnamedArguments | undefined {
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

    setMacro(key: string, value: string | number | SlashCommandClosure, overwrite: boolean = true) {
        if (overwrite || !this.macroList.some((it) => it.key === key)) this.macros[key] = value;
    }

    existsVariableInScope(key: string) {
        return Object.hasOwn(this.variables, key);
    }

    existsVariable(key: string): boolean | undefined {
        return this.existsVariableInScope(key) || this.parent?.existsVariable(key);
    }

    letVariable(key: string, value?: UnnamedArguments) {
        if (this.existsVariableInScope(key))
            throw new SlashCommandScopeVariableExistsError(`Variable named "${key}" already exists.`);
        this.variables[key] = value;
    }

    #variablesFor(key: string) {
        let scope = this as SlashCommandScope | null | undefined;
        while (scope) {
            if (scope.existsVariableInScope(key)) return scope.variables;
            scope = scope.parent;
        }
        throw new SlashCommandScopeVariableNotFoundError(`No such variable: "${key}"`);
    }

    setVariable(
        key: string,
        value: UnnamedArguments | undefined,
        index: string | number | null = null,
        type: string | null = null,
    ) {
        const variables = this.#variablesFor(key);
        if (index != null) {
            let item = variables[key];
            try {
                item = JSON.parse(item as string);
                const numIndex = Number(index);
                (item as VariableMap)[Number.isNaN(numIndex) ? index : numIndex] = convertValueType(value, type);
                item = JSON.stringify(item);
            } catch {
                (item as VariableMap)[index] = convertValueType(value, type);
            }
            variables[key] = item;
        } else {
            variables[key] = value;
        }
        return value;
    }

    getVariable(key: string, index: string | number | null = null) {
        let value = this.#variablesFor(key)[key];
        if (index != null) {
            try {
                value = JSON.parse(value as string);
            } catch {
                // Plain strings also support indexing.
            }
            const numIndex = Number(index);
            value = (value as VariableMap)[Number.isNaN(numIndex) ? index : numIndex];
            if (typeof value === 'object') return JSON.stringify(value);
            return value ?? '';
        }
        return (value as { trim?: () => string } | undefined)?.trim?.() === '' || isNaN(Number(value))
            ? value || ''
            : Number(value);
    }
}

export class SlashCommandScopeVariableExistsError extends Error {}

export class SlashCommandScopeVariableNotFoundError extends Error {}
