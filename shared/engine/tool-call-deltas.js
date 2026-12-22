const INPUT_DELTA_KEY = '__input_json_delta';

/**
 * Providers send partial tool calls across multiple events, one list per choice.
 * @typedef {Record<string, unknown>} ToolFields
 * @typedef {ToolFields & {index?: number, id?: string, signature?: string, thoughtSignature?: string, __input_json_delta?: string}} ToolCall
 * @typedef {object} ToolCallChunk
 * @property {number} [index]
 * @property {string} [type]
 * @property {{index?: number, delta?: {tool_calls?: ToolCall[]}}[]} [choices]
 * @property {{type?: string, message?: ToolCall, partial_json?: string}} [delta]
 * @property {ToolCall} [content_block]
 * @property {{content?: {parts?: {functionCall?: ToolCall, thoughtSignature?: string}[]}}[]} [candidates]
 */

/**
 * @param {ToolCall[][]} toolCalls Updated in place as each provider delta arrives.
 * @param {ToolCallChunk} parsed
 * @param {Record<string, string>} [toolSignatures] Thought signatures by tool call ID.
 */
export function parseToolCalls(toolCalls, parsed, toolSignatures = {}) {
    if (Array.isArray(parsed?.choices)) {
        for (const choice of parsed.choices) {
            const choiceIndex = typeof choice.index === 'number' ? choice.index : null;
            const choiceDelta = choice.delta;

            if (choiceIndex === null || !choiceDelta) {
                continue;
            }

            const toolCallDeltas = choiceDelta?.tool_calls;

            if (!Array.isArray(toolCallDeltas)) {
                continue;
            }

            if (!Array.isArray(toolCalls[choiceIndex])) {
                toolCalls[choiceIndex] = [];
            }

            for (const toolCallDelta of toolCallDeltas) {
                const index = toolCallDelta?.index;
                const toolCallIndex = index !== undefined && index >= 0 ? index : toolCallDeltas.indexOf(toolCallDelta);

                if (isNaN(toolCallIndex)) {
                    continue;
                }

                if (toolCalls[choiceIndex][toolCallIndex] === undefined) {
                    toolCalls[choiceIndex][toolCallIndex] = {};
                }

                const targetToolCall = toolCalls[choiceIndex][toolCallIndex];

                applyToolCallDelta(targetToolCall, toolCallDelta);

                // Transfer thought signature if available
                const id = String(targetToolCall.id);
                if (Object.hasOwn(toolSignatures, id)) {
                    targetToolCall.signature = toolSignatures[id];
                }
            }
        }
    }
    const cohereToolEvents = ['message-start', 'tool-call-start', 'tool-call-delta', 'tool-call-end'];
    if (cohereToolEvents.includes(parsed?.type ?? '') && typeof parsed?.delta?.message === 'object') {
        const choiceIndex = 0;
        const toolCallIndex = parsed?.index ?? 0;

        if (!Array.isArray(toolCalls[choiceIndex])) {
            toolCalls[choiceIndex] = [];
        }

        if (toolCalls[choiceIndex][toolCallIndex] === undefined) {
            toolCalls[choiceIndex][toolCallIndex] = {};
        }

        const targetToolCall = toolCalls[choiceIndex][toolCallIndex];
        applyToolCallDelta(targetToolCall, parsed.delta.message);
    }
    if (typeof parsed?.content_block === 'object') {
        const choiceIndex = 0;
        const toolCallIndex = parsed?.index ?? 0;

        if (parsed?.content_block?.type === 'tool_use') {
            if (!Array.isArray(toolCalls[choiceIndex])) {
                toolCalls[choiceIndex] = [];
            }
            if (toolCalls[choiceIndex][toolCallIndex] === undefined) {
                toolCalls[choiceIndex][toolCallIndex] = {};
            }
            const targetToolCall = toolCalls[choiceIndex][toolCallIndex];
            applyToolCallDelta(targetToolCall, parsed.content_block);
        }
    }
    if (typeof parsed?.delta === 'object') {
        const choiceIndex = 0;
        const toolCallIndex = parsed?.index ?? 0;
        const targetToolCall = toolCalls[choiceIndex]?.[toolCallIndex];
        if (targetToolCall) {
            if (parsed?.delta?.type === 'input_json_delta') {
                const jsonDelta = parsed?.delta?.partial_json;
                if (!targetToolCall[INPUT_DELTA_KEY]) {
                    targetToolCall[INPUT_DELTA_KEY] = '';
                }
                targetToolCall[INPUT_DELTA_KEY] += jsonDelta;
            }
        }
    }
    if (parsed?.type === 'content_block_stop') {
        const choiceIndex = 0;
        const toolCallIndex = parsed?.index ?? 0;
        const targetToolCall = toolCalls[choiceIndex]?.[toolCallIndex];
        if (targetToolCall) {
            const jsonDeltaString = targetToolCall[INPUT_DELTA_KEY];
            if (jsonDeltaString) {
                try {
                    const jsonDelta = { input: JSON.parse(jsonDeltaString) };
                    delete targetToolCall[INPUT_DELTA_KEY];
                    applyToolCallDelta(targetToolCall, jsonDelta);
                } catch (error) {
                    console.warn('[ToolManager] Failed to apply input JSON delta:', error);
                }
            }
        }
    }
    if (Array.isArray(parsed?.candidates)) {
        for (let choiceIndex = 0; choiceIndex < parsed.candidates.length; choiceIndex++) {
            const candidate = parsed.candidates[choiceIndex];
            if (Array.isArray(candidate?.content?.parts)) {
                for (let partIndex = 0; partIndex < candidate.content.parts.length; partIndex++) {
                    const part = candidate.content.parts[partIndex];
                    if (part.functionCall) {
                        if (!Array.isArray(toolCalls[choiceIndex])) {
                            toolCalls[choiceIndex] = [];
                        }
                        const toolCallIndex = toolCalls[choiceIndex].length;
                        if (toolCalls[choiceIndex][toolCallIndex] === undefined) {
                            toolCalls[choiceIndex][toolCallIndex] = {};
                        }
                        const targetToolCall = toolCalls[choiceIndex][toolCallIndex];
                        if (part.thoughtSignature) {
                            targetToolCall.thoughtSignature = part.thoughtSignature;
                        }
                        applyToolCallDelta(targetToolCall, part.functionCall);
                    }
                }
            }
        }
    }
}

/**
 * Apply a tool call delta to a target object.
 * @param {ToolFields} target The target object to apply the delta to
 * @param {ToolFields} delta The delta object to apply
 */
function applyToolCallDelta(target, delta) {
    for (const key in delta) {
        if (!Object.prototype.hasOwnProperty.call(delta, key)) continue;
        if (key === '__proto__' || key === 'constructor') continue;

        const deltaValue = delta[key];
        const targetValue = target[key];

        if (deltaValue === null || deltaValue === undefined) {
            // Don't reset the value if it already exists
            if (targetValue) {
                continue;
            }
            target[key] = deltaValue;
            continue;
        }

        if (typeof deltaValue === 'string') {
            // `id`, `name`, `type` are sent in full by some providers on every
            // streaming chunk; concatenating them would duplicate the value.
            if (key === 'id' || key === 'name' || key === 'type') {
                if (!targetValue) {
                    target[key] = deltaValue;
                }
            } else if (typeof targetValue === 'string') {
                // Concatenate strings
                target[key] = targetValue + deltaValue;
            } else {
                target[key] = deltaValue;
            }
        } else if (typeof deltaValue === 'object' && !Array.isArray(deltaValue)) {
            if (typeof targetValue !== 'object' || targetValue === null || Array.isArray(targetValue)) {
                target[key] = {};
            }
            // Recursively apply deltas to nested objects
            applyToolCallDelta(/** @type {ToolFields} */ (target[key]), /** @type {ToolFields} */ (deltaValue));
        } else {
            // Assign other types directly
            target[key] = deltaValue;
        }
    }
}
