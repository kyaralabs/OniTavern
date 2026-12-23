// Read optional fields from older cards and settings without rewriting their stored representation.
export type Fields = Record<string, unknown>;

export function fields(value: unknown): Fields {
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Fields) : {};
}

export function string(value: unknown) {
    return typeof value === 'string' ? value : '';
}
