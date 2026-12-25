/**
 * /**
 *  * Calculates a hash code for a string.
 *  * cyrb53 (c) 2018 bryc ({@link https://github.com/bryc/code/blob/master/jshash/experimental/cyrb53.js|github.com/bryc})
 *  * License: Public domain (or MIT if needed). Attribution appreciated.
 *  * A fast and simple 53-bit string hash function with decent collision resistance.
 *  * Largely inspired by MurmurHash2/3, but with a focus on speed/simplicity.
 *  *
 * @param str The string to hash.
 * @param seed The seed to use for the hash.
 * @returns The hash code.
 */
export function getStringHash(str: unknown, seed: number = 0): number {
    if (typeof str !== 'string') {
        return 0;
    }

    let h1 = 0xdeadbeef ^ seed,
        h2 = 0x41c6ce57 ^ seed;
    for (let i = 0, ch; i < str.length; i++) {
        ch = str.charCodeAt(i);
        h1 = Math.imul(h1 ^ ch, 2654435761);
        h2 = Math.imul(h2 ^ ch, 1597334677);
    }

    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);

    return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/**
 * Escapes a string for use in a regular expression.
 * @param string The string to escape.
 * @returns The escaped string.
 * @example
 * escapeRegex('^Hello$'); // '\\^Hello\\$'
 */
export function escapeRegex(string: string): string {
    return string.replace(/[/\-\\^$*+?.()|[\]{}]/g, '\\$&');
}

/**
 * Checks if a string is "true" value.
 * @param arg String to check
 * @returns True if the string is true, false otherwise.
 */
export function isTrueBoolean(arg: string): boolean {
    return ['on', 'true', '1'].includes(arg?.trim()?.toLowerCase());
}

/**
 * Checks if a string is "false" value.
 * @param arg String to check
 * @returns True if the string is false, false otherwise.
 */
export function isFalseBoolean(arg: string): boolean {
    return ['off', 'false', '0'].includes(arg?.trim()?.toLowerCase());
}

/**
 * Instantiates a regular expression from a string.
 * @param input The input string.
 * @returns The regular expression instance.
 * @copyright Originally from: https://github.com/IonicaBizau/regex-parser.js/blob/master/lib/index.js
 */
export function regexFromString(input: string): RegExp | undefined {
    try {
        // Parse input
        const m = input.match(/(\/?)(.+)\1([a-z]*)/i);

        if (!m) return;

        // Invalid flags
        if (m[3] && !/^(?!.*?(.).*?\1)[gmixXsuUAJ]+$/.test(m[3])) {
            return RegExp(input);
        }

        // Create the regular expression
        return new RegExp(m[2], m[3]);
    } catch {
        return;
    }
}

/** Escapes text for safe HTML rendering. */
export function escapeHtml(str?: string | null): string {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/** @param preserveUnfinished Keep trailing spaces on unfinished generated replies. */
export function trimToEndSentence(text: string, preserveUnfinished: boolean = false) {
    if (!text) return '';
    const end = /[.!?*")}\x60\]$。！？”）】’」_\p{Emoji_Presentation}\p{Extended_Pictographic}]/u;
    const chars = Array.from(text);
    for (let i = chars.length - 1; i >= 0; i--) {
        if (!end.test(chars[i])) continue;
        const spaced =
            i && /\s/.test(chars[i - 1]) && !/[\p{Emoji_Presentation}\p{Extended_Pictographic}]/u.test(chars[i]);
        return chars
            .slice(0, spaced ? i : i + 1)
            .join('')
            .trimEnd();
    }
    return preserveUnfinished ? text : text.trimEnd();
}

export function trimToStartSentence(input: string) {
    if (!input) {
        return '';
    }

    // Skip the first character, so that leading punctuation or a leading line break doesn't count as a sentence
    const sentenceEnd = /(?:[.!?。！？]+["'*”’」)）\]】]*|\n)\s*/g;
    sentenceEnd.lastIndex = 1;
    return sentenceEnd.test(input) ? input.slice(sentenceEnd.lastIndex) : input;
}

/**
 * Returns a UUID v4 string.
 * @returns A UUID v4 string.
 * @example
 * uuidv4(); // '3e2fd9e1-0a7a-4f6d-9aaf-8a7a4babe7eb'
 */
export function uuidv4(): string {
    if ('randomUUID' in globalThis.crypto) {
        return globalThis.crypto.randomUUID();
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
        const r = (Math.random() * 16) | 0;
        const v = c === 'x' ? r : (r & 0x3) | 0x8;
        return v.toString(16);
    });
}

/**
 * Parses an array either as a comma-separated string or as a JSON array.
 * @param value String to parse
 * @returns The parsed array.
 */
export function parseStringArray(value: string): string[] {
    if (!value || typeof value !== 'string') return [];

    try {
        const parsedValue = JSON.parse(value);
        if (!Array.isArray(parsedValue)) {
            throw new Error('Not an array');
        }
        return parsedValue.map((x) => String(x));
    } catch (e) {
        return value
            .split(',')
            .map((x) => x.trim())
            .filter((x) => x);
    }
}
