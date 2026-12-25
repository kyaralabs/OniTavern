import type { ChoiceDelta, GooglePart, StreamFrame } from './streaming-reply.ts';

// Symbol for not primary swipe error
const NOT_PRIMARY = Symbol('not_primary_swipe');

/**
 * A stream which handles Server-Sent Events from a binary ReadableStream like you get from the fetch API.
 */
class EventSourceStream {
    declare readable: ReadableStream<MessageEvent<string>>;
    declare writable: TextDecoderStream['writable'];

    constructor() {
        const decoder = new TextDecoderStream('utf-8');

        let streamBuffer = '';
        let lastEventId = '';

        function processChunk(controller: TransformStreamDefaultController<MessageEvent<string>>, final = false) {
            // Events are separated by two newlines
            const events = streamBuffer.split(/\r\n\r\n|\r\r|\n\n/g);

            // The leftover text to remain in the buffer is whatever doesn't have two newlines after it. If the buffer ended
            // with two newlines, this will be an empty string.
            streamBuffer = events.pop() ?? '';
            if (final && streamBuffer) events.push(streamBuffer);

            for (const eventChunk of events) {
                let eventType = '';
                // Split up by single newlines.
                const lines = eventChunk.split(/\n|\r|\r\n/g);
                let eventData = '';
                for (const line of lines) {
                    const lineMatch = /([^:]+)(?:: ?(.*))?/.exec(line);
                    if (lineMatch) {
                        const field = lineMatch[1];
                        const value = lineMatch[2] || '';

                        switch (field) {
                            case 'event':
                                eventType = value;
                                break;
                            case 'data':
                                eventData += value;
                                eventData += '\n';
                                break;
                            case 'id':
                                // The ID field cannot contain null, per the spec
                                if (!value.includes('\0')) lastEventId = value;
                                break;
                            // We do nothing for the `delay` type, and other types are explicitly ignored
                        }
                    }
                }

                // https://html.spec.whatwg.org/multipage/server-sent-events.html#dispatchMessage
                // Skip the event if the data buffer is the empty string.
                if (eventData === '') continue;

                eventData = eventData.slice(0, -1);
                // A stream can end without a blank line, or part way through a JSON object.
                if (final && eventData !== '[DONE]') {
                    try {
                        JSON.parse(eventData);
                    } catch {
                        continue;
                    }
                }
                const event = new MessageEvent(eventType || 'message', { data: eventData, lastEventId });
                controller.enqueue(event);
            }
        }

        const sseStream: TransformStream<string, MessageEvent<string>> = new TransformStream({
            transform(chunk, controller) {
                streamBuffer += chunk;
                processChunk(controller);
            },
            flush(controller) {
                processChunk(controller, true);
            },
        });

        decoder.readable.pipeThrough(sseStream);

        this.readable = sseStream.readable;
        this.writable = decoder.writable;
    }
}

export type StreamingPacing = {
    powerUser: { smooth_streaming: boolean; smooth_streaming_speed: number; smooth_streaming_no_think: boolean };
    hasFocus: () => boolean;
    delay: (ms: number) => Promise<void>;
};

/**
 * Gets a delay based on the character.
 * @param s The character.
 * @returns The delay in milliseconds.
 */
function getDelay(s: string, powerUser: StreamingPacing['powerUser']): number {
    if (!s) {
        return 0;
    }

    const speedFactor = Math.max(100 - powerUser.smooth_streaming_speed, 1);
    const defaultDelayMs = speedFactor * 0.4;
    const punctuationDelayMs = defaultDelayMs * 25;

    if ([',', '\n'].includes(s)) {
        return punctuationDelayMs / 2;
    }

    if (['.', '!', '?'].includes(s)) {
        return punctuationDelayMs;
    }

    return defaultDelayMs;
}

type DeltaChoice = { delta: ChoiceDelta & { text?: string } };
type ThinkingChoice = { delta: { content: { thinking: { text: string }[] }[] } };

/** Fields that smooth streaming inspects before forwarding the full provider payload. */
type PacingFrame = {
    type?: string;
    object?: string;
    index?: number;
    content?: string;
    delta?: StreamFrame['delta'];
    candidates?: { index?: number; content?: { parts?: (GooglePart & { functionCall?: unknown })[] } }[];
    choices?: {
        index?: number;
        text?: string;
        thinking?: string;
        delta?: DeltaChoice['delta'];
        message?: ChoiceDelta;
    }[];
};

/**
 * Parses the stream data and returns the parsed data and the chunk to be sent.
 * @param json The provider-specific event payload.
 * @returns The parsed data and the chunk to be sent.
 */
async function* parseStreamData(
    json: PacingFrame,
): AsyncGenerator<{ data: object; chunk: string; reasoning?: boolean }> {
    if (
        typeof json.delta === 'object' &&
        typeof json.delta.message === 'object' &&
        ['tool-plan-delta', 'content-delta'].includes(json.type as string)
    ) {
        // Cohere
        const text = json?.delta?.message?.content?.text ?? '';
        for (let i = 0; i < text.length; i++) {
            const str = (json.delta.message.content as { text: string }).text[i];
            yield {
                data: { ...json, delta: { message: { content: { text: str } } } },
                chunk: str,
            };
        }
        return;
    } else if (typeof json.delta === 'object' && typeof json.delta.text === 'string') {
        // Claude
        if (json.delta.text.length > 0) {
            for (let i = 0; i < json.delta.text.length; i++) {
                const str = json.delta.text[i];
                yield {
                    data: { ...json, delta: { text: str } },
                    chunk: str,
                };
            }
        }
        return;
    } else if (typeof json.delta === 'object' && typeof json.delta.thinking === 'string') {
        // Claude (reasoning content)
        if (json.delta.thinking.length > 0) {
            for (let i = 0; i < json.delta.thinking.length; i++) {
                const str = json.delta.thinking[i];
                yield {
                    data: { ...json, delta: { thinking: str } },
                    chunk: str,
                    reasoning: true,
                };
            }
        }
        return;
    } else if (Array.isArray(json.candidates)) {
        // Google VertexAI / AI Studio
        const primary = json.candidates[0];
        const parts = primary?.content?.parts;
        if ((primary?.index as number) > 0 || !Array.isArray(parts)) return;
        if (parts.some((part) => part.functionCall || part.inlineData)) {
            yield { data: json, chunk: '' };
            return;
        }
        // A final empty text part can carry the signature for the whole reply.
        for (const [index, part] of parts.entries()) {
            if (typeof part.text !== 'string') continue;
            const hasMoreText = parts.slice(index + 1).some((next) => next.text);
            const length = part.text.length || (part.thoughtSignature ? 1 : 0);
            for (let i = 0; i < length; i++) {
                const addNewline = hasMoreText && i === part.text.length - 1;
                const text = part.text.charAt(i) + (addNewline ? '\n\n' : '');
                const candidate = { ...primary, content: { ...primary.content, parts: [{ ...part, text }] } };
                yield { data: { ...json, candidates: [candidate] }, chunk: text, reasoning: part.thought ?? false };
            }
        }
        return;
    } else if (typeof json.content === 'string' && json.content.length > 0 && json.object !== 'chat.completion.chunk') {
        // llama.cpp?
        const isNotPrimary = (json?.index as number) > 0;
        if (isNotPrimary) {
            throw new Error('Not a primary swipe', { cause: NOT_PRIMARY });
        }
        for (let i = 0; i < json.content.length; i++) {
            const str = json.content[i];
            yield {
                data: { ...json, content: str },
                chunk: str,
            };
        }
        return;
    } else if (Array.isArray(json.choices)) {
        // Splitting only the first choice into characters would drop the other swipes.
        if (json.choices.length !== 1 || (json.choices[0]?.index as number) > 0) {
            throw new Error('Not a primary swipe', { cause: NOT_PRIMARY });
        }

        if (typeof json.choices[0].text === 'string' && json.choices[0].text.length > 0) {
            for (let j = 0; j < json.choices[0].text.length; j++) {
                const str = json.choices[0].text[j];
                const choiceClone = structuredClone(json.choices[0]);
                choiceClone.text = str;
                const choices = [choiceClone];
                yield {
                    data: { ...json, choices },
                    chunk: str,
                };
            }
            return;
        } else if (typeof json.choices[0].thinking === 'string' && json.choices[0].thinking.length > 0) {
            for (let j = 0; j < json.choices[0].thinking.length; j++) {
                const str = json.choices[0].thinking[j];
                const choiceClone = structuredClone(json.choices[0]);
                choiceClone.thinking = str;
                const choices = [choiceClone];
                yield {
                    data: { ...json, choices },
                    chunk: str,
                    reasoning: true,
                };
            }
            return;
        } else if (typeof json.choices[0].delta === 'object') {
            if (typeof json.choices[0].delta.text === 'string' && json.choices[0].delta.text.length > 0) {
                for (let j = 0; j < json.choices[0].delta.text.length; j++) {
                    const str = json.choices[0].delta.text[j];
                    const choiceClone = structuredClone(json.choices[0]) as DeltaChoice;
                    choiceClone.delta.text = str;
                    const choices = [choiceClone];
                    yield {
                        data: { ...json, choices },
                        chunk: str,
                    };
                }
                return;
            } else if (
                typeof json.choices[0].delta.reasoning_content === 'string' &&
                json.choices[0].delta.reasoning_content.length > 0
            ) {
                for (let j = 0; j < json.choices[0].delta.reasoning_content.length; j++) {
                    const str = json.choices[0].delta.reasoning_content[j];
                    const isLastSymbol = j === json.choices[0].delta.reasoning_content.length - 1;
                    const choiceClone = structuredClone(json.choices[0]) as DeltaChoice;
                    choiceClone.delta.reasoning_content = str;
                    choiceClone.delta.content = isLastSymbol ? choiceClone.delta.content : '';
                    const choices = [choiceClone];
                    yield {
                        data: { ...json, choices },
                        chunk: str,
                        reasoning: true,
                    };
                }
                return;
            } else if (
                typeof json.choices[0].delta.reasoning === 'string' &&
                json.choices[0].delta.reasoning.length > 0
            ) {
                for (let j = 0; j < json.choices[0].delta.reasoning.length; j++) {
                    const str = json.choices[0].delta.reasoning[j];
                    const isLastSymbol = j === json.choices[0].delta.reasoning.length - 1;
                    const choiceClone = structuredClone(json.choices[0]) as DeltaChoice;
                    choiceClone.delta.reasoning = str;
                    choiceClone.delta.content = isLastSymbol ? choiceClone.delta.content : '';
                    const choices = [choiceClone];
                    yield {
                        data: { ...json, choices },
                        chunk: str,
                        reasoning: true,
                    };
                }
                return;
            } else if (typeof json.choices[0].delta.content === 'string' && json.choices[0].delta.content.length > 0) {
                for (let j = 0; j < json.choices[0].delta.content.length; j++) {
                    const str = json.choices[0].delta.content[j];
                    const choiceClone = structuredClone(json.choices[0]) as DeltaChoice;
                    choiceClone.delta.content = str;
                    const choices = [choiceClone];
                    yield {
                        data: { ...json, choices },
                        chunk: str,
                    };
                }
                return;
            } else if (Array.isArray(json.choices[0].delta.content) && json.choices[0].delta.content.length > 0) {
                if (
                    Array.isArray(json.choices[0].delta.content[0].thinking) &&
                    json.choices[0].delta.content[0].thinking.length > 0
                ) {
                    if (
                        typeof json.choices[0].delta.content[0].thinking[0].text === 'string' &&
                        json.choices[0].delta.content[0].thinking[0].text.length > 0
                    ) {
                        for (let j = 0; j < json.choices[0].delta.content[0].thinking[0].text.length; j++) {
                            const str = json.choices[0].delta.content[0].thinking[0].text[j];
                            const choiceClone = structuredClone(json.choices[0]) as ThinkingChoice;
                            choiceClone.delta.content[0].thinking[0].text = str;
                            const choices = [choiceClone];
                            yield {
                                data: { ...json, choices },
                                chunk: str,
                                reasoning: true,
                            };
                        }
                        return;
                    }
                }
            }
        } else if (typeof json.choices[0].message === 'object') {
            if (typeof json.choices[0].message.content === 'string' && json.choices[0].message.content.length > 0) {
                for (let j = 0; j < json.choices[0].message.content.length; j++) {
                    const str = json.choices[0].message.content[j];
                    const choiceClone = structuredClone(json.choices[0]) as { message: ChoiceDelta };
                    choiceClone.message.content = str;
                    const choices = [choiceClone];
                    yield {
                        data: { ...json, choices },
                        chunk: str,
                    };
                }
                return;
            }
        }
    }

    throw new Error('Unknown event data format');
}

/**
 * Like the default one, but multiplies the events by the number of letters in the event data.
 */
class SmoothEventSourceStream extends EventSourceStream {
    constructor({ powerUser, hasFocus, delay }: StreamingPacing) {
        super();
        let lastStr = '';

        const transformStream: TransformStream<MessageEvent<string>, MessageEvent<string>> = new TransformStream({
            async transform(chunk, controller) {
                const event = chunk;
                const data = event.data;
                try {
                    const focused = hasFocus();

                    if (data === '[DONE]') {
                        lastStr = '';
                        return controller.enqueue(event);
                    }

                    const json: PacingFrame = JSON.parse(data);

                    if (!json) {
                        lastStr = '';
                        return controller.enqueue(event);
                    }

                    for await (const parsed of parseStreamData(json)) {
                        !(powerUser.smooth_streaming_no_think && parsed.reasoning) &&
                            focused &&
                            (await delay(getDelay(lastStr, powerUser)));
                        controller.enqueue(new MessageEvent(event.type, { data: JSON.stringify(parsed.data) }));
                        lastStr = parsed.chunk;
                    }
                } catch (error) {
                    if (error instanceof Error && error.cause !== NOT_PRIMARY) {
                        console.debug('Smooth Streaming parsing error', error);
                    }
                    controller.enqueue(event);
                }
            },
        });

        this.readable = this.readable.pipeThrough(transformStream);
    }
}

export function getEventSourceStream(pacing: StreamingPacing) {
    if (pacing.powerUser.smooth_streaming) {
        return new SmoothEventSourceStream(pacing);
    }

    return new EventSourceStream();
}

export default EventSourceStream;
