import { substituteParams } from '../macros/macro-system.js';
import { escapeRegex } from '../strings.js';

// Getters return the first spelling of a position, even when a script used its alias.
export const notePositions = { after: 0, scenario: 0, chat: 1, before_scenario: 2, before: 2 };
export const noteRoles = { system: 0, user: 1, assistant: 2 };

/** @typedef {{prefix: string, suffix: string, separator: string}} ReasoningTemplate */

/** Unlike automatic parsing, /reasoning-parse can remove a block from the middle of a reply.
 * @param {string} text
 * @param {ReasoningTemplate} template
 * @param {boolean} strict
 * @param {boolean} trim
 */
export function parseReasoningBlock(text, template, strict, trim) {
    if (!template.prefix || !template.suffix) return null;
    try {
        const pattern = new RegExp(
            `${strict ? '^\\s*?' : ''}${escapeRegex(template.prefix)}(.*?)${escapeRegex(template.suffix)}`,
            'is',
        );
        const source = String(text);
        const match = pattern.exec(source);
        if (!match) return { reasoning: '', content: source };
        const reasoning = match[1];
        const content = source.slice(0, match.index) + source.slice(match.index + match[0].length);
        return trim ? { reasoning: reasoning.trim(), content: content.trim() } : { reasoning, content };
    } catch (error) {
        console.error('[Reasoning] Error parsing reasoning block', error);
        return null;
    }
}

/**
 * @param {string} reasoning
 * @param {string} content
 * @param {ReasoningTemplate} template
 */
export function formatReasoningBlock(reasoning, content, template) {
    if (!reasoning || !template.prefix || !template.suffix) return { formatted: content, contentOnly: content };
    const prefix = substituteParams(template.prefix);
    const suffix = substituteParams(template.suffix);
    const separator = substituteParams(template.separator || '');
    return { formatted: `${prefix}${reasoning}${suffix}${separator}${content}`, contentOnly: content };
}
