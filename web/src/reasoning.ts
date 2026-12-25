import { joinTextParts } from '#shared/streaming-reply.ts';
import { escapeRegex } from '#shared/strings.ts';
import { fields, string, type Fields } from './fields.ts';
import type { Solo } from './solo.ts';

export function parts(value: unknown) {
    return Array.isArray(value) ? value.map(fields) : [];
}

// Several providers return an OpenAI-style choice alongside their native reply.
// Claude's choice can be empty if the first block was thinking. Gemini signs text
// even when the user has turned off visible thoughts.
export function readCompletion(data: Fields, settings: Solo['settings']) {
    const source = settings.chat_completion_source;
    const choice = parts(data.choices)[0];
    const message = fields(choice?.message);
    const content = message.content ?? choice?.text;
    let text = Array.isArray(content) ? joinTextParts(content) : string(content);
    let reasoning = '';
    let signature = '';

    switch (source) {
        case 'claude': {
            const blocks = parts(data.content);
            if (blocks.length)
                text = blocks
                    .filter((p) => p.type === 'text')
                    .map((p) => p.text)
                    .join('\n\n');
            reasoning = blocks
                .filter((p) => p.type === 'thinking')
                .map((p) => p.thinking)
                .join('\n\n');
            break;
        }
        case 'cohere': {
            const reply = fields(data.message);
            text = string(parts(reply.content)[0]?.text ?? reply.tool_plan) || text;
            break;
        }
        case 'makersuite':
        case 'vertexai': {
            const blocks = parts(fields(data.responseContent).parts);
            reasoning = blocks
                .filter((p) => p.thought)
                .map((p) => p.text)
                .join('\n\n');
            for (const block of blocks) {
                if (block.thoughtSignature && typeof block.text === 'string')
                    signature = string(block.thoughtSignature);
            }
            break;
        }
        case 'mistralai':
            reasoning = parts(parts(content)[0]?.thinking)
                .map((p) => p.text)
                .filter(Boolean)
                .join('\n\n');
            break;
        case 'openrouter': {
            reasoning = string(message.reasoning ?? message.reasoning_content);
            const detail = parts(message.reasoning_details).find(
                (p) => p.type === 'reasoning.encrypted' && p.data && !string(p.id).startsWith('tool_'),
            );
            signature = string(detail?.data);
            break;
        }
        case 'deepseek':
        case 'xai':
            reasoning = string(message.reasoning_content);
            break;
        case 'aimlapi':
        case 'pollinations':
        case 'moonshot':
        case 'chutes':
        case 'electronhub':
        case 'nanogpt':
        case 'siliconflow':
        case 'zai':
        case 'workers_ai':
        case 'fireworks':
        case 'custom':
            reasoning = string(message.reasoning_content ?? message.reasoning);
    }
    return { text, reasoning: settings.show_thoughts ? reasoning : '', signature };
}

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
