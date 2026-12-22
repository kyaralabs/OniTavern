/**
 * Values can come from saved user data, scripts (including closures), or macro arguments.
 * @typedef {Record<string, any>} VariableMap
 * @typedef {{key?: string, index?: string|number, as?: string, [key: string]: unknown}} VariableArgs
 * @typedef {ReturnType<typeof createVariables>} Variables
 */

/**
 * Use the active chat and settings on every operation. Switching chats replaces the metadata object.
 * @param {object} inputs
 * @param {() => {variables?: VariableMap, [key: string]: unknown}} inputs.getChatMetadata
 * @param {() => VariableMap} inputs.getGlobalVariables
 * @param {() => void} inputs.saveMetadataDebounced
 * @param {() => void} inputs.saveSettingsDebounced
 * @param {(value: unknown, type?: string) => unknown} inputs.convertValueType
 */
export function createVariables({
    getChatMetadata,
    getGlobalVariables,
    saveMetadataDebounced,
    saveSettingsDebounced,
    convertValueType,
}) {
    function getLocalVariables() {
        const metadata = getChatMetadata();
        if (!metadata.variables) metadata.variables = {};
        return metadata.variables;
    }

    /**
     * @param {'local' | 'global'} scope
     * @param {() => VariableMap} read
     * @param {() => void} save
     */
    function createScope(scope, read, save) {
        /**
         * @param {string} name
         * @param {VariableArgs} [args]
         */
        function get(name, args = {}) {
            let value = read()[args.key ?? name];
            if (args.index !== undefined) {
                try {
                    value = JSON.parse(value);
                    const numIndex = Number(args.index);
                    value = value[Number.isNaN(numIndex) ? args.index : numIndex];
                    if (typeof value === 'object') value = JSON.stringify(value);
                } catch {
                    // A plain string can still be read even when an index was requested.
                }
            }

            return value?.trim?.() === '' || isNaN(Number(value)) ? value || '' : Number(value);
        }

        /**
         * @param {string} name
         * @param {unknown} value
         * @param {VariableArgs} [args]
         */
        function set(name, value, args = {}) {
            if (!name) throw new Error('Variable name cannot be empty or undefined.');

            const variables = read();
            if (args.index !== undefined) {
                try {
                    let container = JSON.parse(variables[name] ?? 'null');
                    const numIndex = Number(args.index);
                    if (Number.isNaN(numIndex)) {
                        if (container === null) container = {};
                        container[args.index] = convertValueType(value, args.as);
                    } else {
                        if (container === null) container = [];
                        container[numIndex] = convertValueType(value, args.as);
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

        /**
         * @param {string} name
         * @param {unknown} value
         */
        function add(name, value) {
            const currentValue = get(name) || 0;
            try {
                const parsedValue = JSON.parse(currentValue);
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

        /** @param {string} name */
        function has(name) {
            // Existence checks must not create the variables map in a fresh chat.
            const variables = scope === 'local' ? getChatMetadata().variables : getGlobalVariables();
            return variables && variables[name] !== undefined;
        }

        /** @param {string} name */
        function del(name) {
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
            /** @param {string} name */
            inc: (name) => add(name, 1),
            /** @param {string} name */
            dec: (name) => add(name, -1),
            has,
        };
    }

    return {
        local: createScope('local', getLocalVariables, saveMetadataDebounced),
        global: createScope('global', getGlobalVariables, saveSettingsDebounced),
    };
}
