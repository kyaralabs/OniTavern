import { isTrueBoolean } from '../strings.ts';
import { SlashCommandClosure } from './SlashCommandClosure.ts';

/** Convert a script value using the requested type or its Python alias. */
export function convertValueType(value: string, type: 'array' | 'list'): unknown[];
export function convertValueType(value: unknown, type?: string | null): unknown;
export function convertValueType(value: unknown, type?: string | null): unknown {
    if (value instanceof SlashCommandClosure || typeof type !== 'string') {
        return value;
    }

    switch (type.trim().toLowerCase()) {
        case 'string':
        case 'str':
            return String(value);

        case 'null':
            return null;

        case 'undefined':
        case 'none':
            return undefined;

        case 'number':
            return Number(value);

        case 'int':
            return parseInt(value as string, 10);

        case 'float':
            return parseFloat(value as string);

        case 'boolean':
        case 'bool':
            return isTrueBoolean(value as string);

        case 'list':
        case 'array':
            try {
                const parsedArray: unknown = JSON.parse(value as string);
                if (Array.isArray(parsedArray)) {
                    return parsedArray;
                }
                // The value is not an array
                return [];
            } catch {
                return [];
            }

        case 'object':
        case 'dict':
        case 'dictionary':
            try {
                const parsedObject: unknown = JSON.parse(value as string);
                if (typeof parsedObject === 'object') {
                    return parsedObject;
                }
                // The value is not an object
                return {};
            } catch {
                return {};
            }

        default:
            return value;
    }
}
