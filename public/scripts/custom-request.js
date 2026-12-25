import { extractJsonFromData, extractMessageFromData, getRequestHeaders } from '../script.js';
import { extractReasoningFromData } from './reasoning.js';
import { getChatCompletionErrorMessage, tryParseStreamingError, oai_settings } from './openai.js';
import { readProfileStream } from '#shared/chat-completion-request.js';
import { isDataURL } from './utils.js';

/**
 * @typedef {Object} ExtractedData
 * @property {string} content - Extracted content.
 * @property {string} reasoning - Extracted reasoning.
 */

/** @typedef {import('#shared/chat-completion-request.js').StreamResponse} StreamResponse */

export class ChatCompletionService {
    /**
     * Sends a chat completion request
     * @param {Pick<import('#shared/generation-parameters.js').GenerationRequest, 'chat_completion_source' | 'messages' | 'stream' | 'json_schema'>} data Request data
     * @param {boolean?} extractData Extract message from the response. Default true
     * @param {AbortSignal?} signal Abort signal
     * @returns {Promise<ExtractedData | (() => AsyncGenerator<StreamResponse>)>} If not streaming, returns extracted data; if streaming, returns a function that creates an AsyncGenerator
     * @throws {Error}
     */
    static async sendRequest(data, extractData = true, signal = null) {
        const response = await fetch('/api/backends/chat-completions/generate', {
            method: 'POST',
            headers: getRequestHeaders(),
            cache: 'no-cache',
            body: JSON.stringify(data),
            signal: signal ?? new AbortController().signal,
        });

        if (!data.stream) {
            const json = await response.json();
            if (!response.ok || json.error) {
                throw new Error(getChatCompletionErrorMessage(json, response));
            }

            if (!extractData) {
                return json;
            }

            const result = {
                content: extractMessageFromData(json),
                reasoning: extractReasoningFromData(json, {
                    chatCompletionSource: data.chat_completion_source,
                    ignoreShowThoughts: true,
                }),
            };
            // Try parse JSON
            if (data.json_schema) {
                result.content = JSON.parse(
                    extractJsonFromData(json, { chatCompletionSource: data.chat_completion_source }),
                );
            }
            return result;
        }

        if (!response.ok) {
            const text = await response.text();
            tryParseStreamingError(response, text, { quiet: true });

            throw new Error(`Got response status ${response.status}`);
        }

        return readProfileStream(response, {
            getSource: () => data.chat_completion_source ?? oai_settings.chat_completion_source,
            checkError: (rawData) => tryParseStreamingError(response, rawData, { quiet: true }),
            isDataURL,
        });
    }
}
