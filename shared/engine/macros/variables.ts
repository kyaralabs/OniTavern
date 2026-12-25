/** Values can come from saved user data, scripts (including closures), or macro arguments. */
export type VariableMap = Record<string, unknown>;
export type VariableArgs = { key?: string; index?: string | number; as?: string; [key: string]: unknown };
export type Variables = ReturnType<typeof createVariables>;

/** Use the active chat and settings on every operation. Switching chats replaces the metadata object. */
export function createVariables({
    getChatMetadata,
    getGlobalVariables,
    saveMetadataDebounced,
    saveSettingsDebounced,
    convertValueType,
}: {
    getChatMetadata: () => { variables?: VariableMap; [key: string]: unknown };
    getGlobalVariables: () => VariableMap;
    saveMetadataDebounced: () => void;
    saveSettingsDebounced: () => void;
    convertValueType: (value: unknown, type?: string) => unknown;
}) {
    function getLocalVariables() {
        const metadata = getChatMetadata();
        if (!metadata.variables) metadata.variables = {};
        return metadata.variables;
    }

    function createScope(scope: 'local' | 'global', read: () => VariableMap, save: () => void) {
        function get(name: string, args: VariableArgs = {}) {
            let value = read()[args.key ?? name];
            if (args.index !== undefined) {
                try {
                    // JSON.parse coerces non-string script values. Keep that conversion inside the try.
                    value = JSON.parse(value as string);
                    const numIndex = Number(args.index);
                    value = (value as VariableMap)[Number.isNaN(numIndex) ? args.index : numIndex];
                    if (typeof value === 'object') value = JSON.stringify(value);
                } catch {
                    // A plain string can still be read even when an index was requested.
                }
            }

            return (value as { trim?: () => string } | undefined)?.trim?.() === '' || isNaN(Number(value))
                ? value || ''
                : Number(value);
        }

        function set(name: string, value: unknown, args: VariableArgs = {}) {
            if (!name) throw new Error('Variable name cannot be empty or undefined.');

            const variables = read();
            if (args.index !== undefined) {
                try {
                    let container: unknown = JSON.parse((variables[name] ?? 'null') as string);
                    const numIndex = Number(args.index);
                    if (Number.isNaN(numIndex)) {
                        if (container === null) container = {};
                        (container as VariableMap)[args.index] = convertValueType(value, args.as);
                    } else {
                        if (container === null) container = [];
                        (container as VariableMap)[numIndex] = convertValueType(value, args.as);
                    }
                    variables[name] = JSON.stringify(container);
                } catch {
                    // Leave unparseable data unchanged, but still request a save.
                }
            } else {
                variables[name] = value;
            }
            save();
            return value;
        }

        function add(name: string, value: unknown): string | number | unknown[] {
            const currentValue = get(name) || 0;
            try {
                const parsedValue: unknown = JSON.parse(currentValue as string);
                if (Array.isArray(parsedValue)) {
                    parsedValue.push(value);
                    set(name, JSON.stringify(parsedValue));
                    return parsedValue;
                }
            } catch {
                // Ignore non-array values.
            }
            const increment = Number(value);

            if (isNaN(increment) || isNaN(Number(currentValue))) {
                const stringValue = String(currentValue || '') + value;
                set(name, stringValue);
                return stringValue;
            }

            const newValue = Number(currentValue) + increment;
            if (isNaN(newValue)) return '';
            set(name, newValue);
            return newValue;
        }

        function has(name: string) {
            // Existence checks must not create the variables map in a fresh chat.
            const variables = scope === 'local' ? getChatMetadata().variables : getGlobalVariables();
            return variables && variables[name] !== undefined;
        }

        function del(name: string) {
            if (!has(name)) {
                console.warn(`The ${scope} variable "${name}" does not exist.`);
                return '';
            }

            delete read()[name];
            save();
            return '';
        }

        return {
            get,
            set,
            del,
            add,

            inc: (name: string) => add(name, 1),

            dec: (name: string) => add(name, -1),
            has,
        };
    }

    return {
        local: createScope('local', getLocalVariables, saveMetadataDebounced),
        global: createScope('global', getGlobalVariables, saveSettingsDebounced),
    };
}
