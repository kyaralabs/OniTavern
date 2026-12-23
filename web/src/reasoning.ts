import { escapeRegex } from '#shared/strings.js';
import { fields, string, type Solo } from './solo.ts';

// Each stream frame contains the whole reply so far. Only the leading block
// belongs to reasoning. Later occurrences can be part of the answer.
export function splitReasoning(power: Solo['power'], text: string, { streaming = false, continuing = false } = {}) {
    const format = fields(power.reasoning);
    if (!format.auto_parse) return;
    const prefix = string(format.prefix ?? '<think>');
    const suffix = string(format.suffix ?? '</think>');
    if (!prefix || !suffix) return;
    if (streaming && prefix.toLowerCase().startsWith(text.trimStart().toLowerCase())) {
        return { reasoning: '', content: '' };
    }
    // When resuming an unfinished thought the provider may repeat the opening marker.
    const opening = '\\s*?' + escapeRegex(prefix);
    const start = continuing ? '(?:' + opening + ')?' : opening;
    const end = streaming ? '(?:' + escapeRegex(suffix) + '|$)' : escapeRegex(suffix);
    const match = new RegExp('^' + start + '(.*?)' + end, 'is').exec(text);
    if (!match) return;
    const reasoning = match[1];
    const content = text.slice(match[0].length);
    return power.trim_spaces === false
        ? { reasoning, content }
        : { reasoning: reasoning.trim(), content: content.trim() };
}
