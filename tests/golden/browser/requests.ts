import { fields, string } from '../../../web/src/fields.ts';
import { getChatCompletionModel, selectedModel } from '#shared/chat-completion-models.js';
import { requestChatCompletion, readProfileStream } from '#shared/chat-completion-request.js';
import { chat_completion_sources } from '#shared/prompt-constants.js';
import { createGenerationParameters, type ChatCompletionMessage } from '#shared/generation-parameters.js';
import {
    isImageInliningSupported,
    isVideoInliningSupported,
    isAudioInliningSupported,
    contextSliderMaximum,
    temperatureMaximum,
} from '#shared/model-limits.js';
import { chatNames, generationInputs } from '../../../web/src/solo-prompt.ts';
import { sendCompletion } from '../../../web/src/api.ts';
import { beginMacros } from '../../../web/src/chat-macros.ts';
import { context } from './context.ts';

export async function models() {
    const { solo, file } = await context();
    const { power, settings } = solo;
    power.request_token_probabilities = true;
    power.custom_stopping_strings = JSON.stringify(['one', 'two', 'three', 'four', 'too long for Google', 'six']);
    const initial = {
        ...settings,
        seed: 42,
        n: 2,
        reasoning_effort: 'max',
        verbosity: 'low',
        media_inlining: true,
        function_calling: false,
        openai_model: 'gpt-6-astra',
        openrouter_model: 'OR_Website',
        openrouter_providers: ['Novita', 'Anthropic'],
        azure_openai_model: 'gpt-4o',
        azure_base_url: 'https://azure.example',
        azure_deployment_name: 'production',
        workers_ai_account_id: 'sample',
        custom_url: 'https://provider.example/v1',
        custom_include_body: 'speaker: {{user}}',
        additional_parameters: { groq: { include_body: 'speaker: {{char}}' } },
        assistant_prefill: 'As {{char}}',
    };

    const limits: Record<string, unknown> = {};
    for (const source of Object.values(chat_completion_sources)) {
        Object.assign(settings, initial, { chat_completion_source: source });
        const id = selectedModel(settings);
        const contextMax = contextSliderMaximum(source, id, undefined, settings, solo.models);
        const temperature = temperatureMaximum(source, id, solo.models);
        settings.openai_max_context = Math.min(settings.openai_max_context, contextMax);
        const { getInputBudget } = beginMacros(solo, [], file, 'normal');
        limits[source] = {
            context: String(contextMax),
            temperature: String(temperature),
            budget: getInputBudget(),
            image: isImageInliningSupported(settings, solo.models),
            video: isVideoInliningSupported(settings, solo.models),
            audio: isAudioInliningSupported(settings, solo.models),
        };
        const { generate_data } = await createGenerationParameters(
            generationInputs(solo, chatNames(solo), file),
            settings,
            getChatCompletionModel(settings),
            'normal',
            [{ role: 'user', content: 'Hello' }],
        );
        await sendCompletion(generate_data, new AbortController().signal);
    }
    // Start each override from the same settings, independent of the last source's slider limits.
    const cases = [
        ['openai', 'o1'],
        ['openai', 'gpt-4-vision-preview'],
        ['openai', 'gpt-5.2', 'auto'],
        ['openai', 'gpt-5.6'],
        ['openai', 'gpt-6-sol', 'min'],
        ['openrouter', 'openai/o3'],
        ['openrouter', 'anthropic/claude-opus-5'],
        ['custom', 'koboldcpp/local'],
        ['xai', 'grok-3-mini'],
        ['xai', 'grok-4-fast-non-reasoning'],
        ['moonshot', 'kimi-k2.5'],
        ['deepseek', 'deepseek-v4-flash', 'min'],
        ['workers_ai', '@cf/meta/llama'],
    ];
    const overrides = [];
    for (const [source, model, effort = 'max'] of cases) {
        const options = {
            ...initial,
            chat_completion_source: source,
            reasoning_effort: effort,
            stream_openai: true,
        };

        const messages: ChatCompletionMessage[] = [
            { role: 'system', content: 'System' },
            { role: 'user', content: 'Hello' },
        ];
        if (source === 'deepseek') {
            const image = { type: 'image_url', image_url: { url: 'data:image/png;base64,ABCD' } };
            messages.unshift({ role: 'assistant', content: [image] });
        }
        Object.assign(settings, options);
        const jsonSchema = source === 'workers_ai' ? { name: 'answer', value: { type: 'object' } } : null;
        const result = await createGenerationParameters(
            generationInputs(solo, chatNames(solo), file),
            settings,
            model,
            'normal',
            messages,
            { jsonSchema },
        );
        overrides.push(JSON.stringify(result.generate_data));
    }
    return { limits, overrides };
}

type StreamCase = {
    events: object[];
    source?: string;
    stop?: boolean;
    smooth?: boolean;
    hideThoughts?: boolean;
    profile?: boolean;
};

export async function streams(cases: Record<string, StreamCase>) {
    const { solo, file } = await context();
    const { settings } = solo;
    const results: string[] = [];
    for (const [name, sample] of Object.entries(cases)) {
        const source = sample.source ?? Object.values(chat_completion_sources).find((s) => s === name) ?? 'custom';
        Object.assign(settings, {
            chat_completion_source: source,
            openai_model: 'gpt-4o',
            stream_openai: true,
            function_calling: true,
            custom_prompt_post_processing: '',
            n: name === 'swipes' ? 2 : 1,
            show_thoughts: !sample.hideThoughts,
        });
        const abort = new AbortController();
        const { signal } = abort;
        const frames: string[] = [];
        let attempts = 0;
        async function send() {
            attempts++;
            const stream = new ReadableStream<Uint8Array>({
                start(controller) {
                    const bytes = new TextEncoder();
                    for (const event of sample.events) {
                        for (const byte of bytes.encode('data: ' + JSON.stringify(event) + '\r\n\r\n')) {
                            controller.enqueue(Uint8Array.of(byte));
                        }
                    }
                    if (sample.stop) {
                        signal.addEventListener('abort', () => controller.error(signal.reason));
                    } else {
                        controller.enqueue(bytes.encode('data: [DONE]'));
                        controller.close();
                    }
                },
            });
            return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
        }
        const { counter } = beginMacros(solo, [], file, 'normal');
        const parameters = await createGenerationParameters(
            generationInputs(solo, chatNames(solo), file),
            settings,
            getChatCompletionModel(settings),
            'normal',
            [{ role: 'user', content: 'Hello' }],
        );
        const isDataURL = (url: string) => url.startsWith('data:');
        const message = (data: object) => string(fields(fields(data).error).message);
        const read = sample.profile
            ? readProfileStream(await send(), {
                  getSource: () => source,
                  checkError(raw) {
                      const error = message(JSON.parse(raw));
                      if (error) throw new Error(error);
                  },
                  isDataURL,
              })
            : await requestChatCompletion(
                  parameters,
                  { type: 'normal', signal, itemized: null, depth: 0 },
                  {
                      send,
                      settings,
                      isDataURL,
                      getChatCompletionErrorMessage: message,
                      promptParts: new WeakMap(),
                      requestTokens: counter.requestTokens,
                      trackPromptUsage: counter.trackPromptUsage,
                      pacing: {
                          powerUser: {
                              smooth_streaming: !!sample.smooth,
                              smooth_streaming_speed: 100,
                              smooth_streaming_no_think: false,
                          },
                          hasFocus: () => true,
                          delay: async () => {},
                      },
                      isToolCallingSupported: () => true,
                      saveSettingsDebounced: () => {},
                      checkQuotaError: () => {},
                      checkModerationError: () => {},
                      onError: () => {},
                      onRetry: () => {},
                      onLogprobs: () => {},
                  },
              );
        if (typeof read !== 'function') throw new Error('Expected a stream');
        try {
            for await (const frame of read()) {
                // State, swipes and tools are live objects shared by successive yields.
                frames.push(JSON.stringify(frame));
                if (sample.stop) abort.abort();
            }
        } catch (error) {
            if (!(error instanceof Error)) throw error;
            frames.push(JSON.stringify({ error: error.name, message: error.message }));
        }
        results.push(
            `    "${name}": { "attempts": ${attempts}, "frames": [\n        ${frames.join(',\n        ')}\n    ] }`,
        );
    }
    return '{\n' + results.join(',\n') + '\n}\n';
}
