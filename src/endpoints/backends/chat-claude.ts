import process from 'node:process';
import { RESPONSE_ALREADY_SENT } from '@hono/node-server/utils/response';
import fetch from 'node-fetch';
import { type Context, send } from '../../routing.ts';
import { readSecret, SECRET_KEYS } from '../secrets.ts';
import * as API from './chat-urls.ts';
import { color, disconnectSignal, flattenSchema, getConfigValue, tryParse } from '../../util.ts';
import {
    convertClaudeMessages,
    cachingAtDepthForClaude,
    getPromptNames,
    calculateClaudeBudgetTokens,
} from '../../prompt-converters.ts';
import {
    type ChatBody,
    type ChatRequest,
    type ChatTool,
    isFunctionTool,
    cacheTTL,
    enableSystemPromptCache,
    cachingAtDepth,
    streamReply,
    promptRoles,
    checkPromptRoles,
} from './chat-request.ts';

const enableAdaptiveThinking = getConfigValue('claude.enableAdaptiveThinking', true, 'boolean');

type ClaudePrompt = ReturnType<typeof convertClaudeMessages>;
type ClaudeTool = {
    name: unknown;
    description?: unknown;
    input_schema?: unknown;
    type?: string;
    cache_control?: { type: 'ephemeral'; ttl: string };
};
type ClaudeRequest = Pick<ChatBody, 'model' | 'max_tokens' | 'temperature' | 'top_p' | 'top_k' | 'stream'> & {
    system?: ClaudePrompt['systemPrompt'];
    messages: ClaudePrompt['messages'];
    stop_sequences: string[];
    tool_choice?: { type: ChatBody['tool_choice']; name?: unknown };
    tools?: ClaudeTool[];
    output_config?: { format?: { type: 'json_schema'; schema: unknown }; effort?: string };
    thinking?: { type: 'adaptive'; display?: 'summarized' } | { type: 'enabled'; budget_tokens: number };
};
type ClaudeResponse = { content?: { text?: string }[]; model?: string; usage?: unknown };

export async function sendClaudeRequest(request: ChatRequest, c: Context) {
    const apiUrl = new URL(request.body.reverse_proxy || API.CLAUDE).toString();
    const apiKey = request.body.reverse_proxy
        ? request.body.proxy_password
        : readSecret(request.user.directories, SECRET_KEYS.CLAUDE, request.body.secret_id);
    const divider = '-'.repeat(process.stdout.columns);

    if (!apiKey) {
        console.warn(color.red(`Claude API key is missing.\n${divider}`));
        return send(c, { error: true }, 400);
    }

    try {
        const signal = disconnectSignal(c.env.outgoing);
        const betaHeaders = ['output-128k-2025-02-19', 'context-1m-2025-08-07'];
        const tools = (request.body.tools ?? []) as ChatTool[];
        const useTools = tools.length > 0;
        const useSystemPrompt = Boolean(request.body.use_sysprompt);
        const roles = promptRoles(request.body.messages);
        const convertedPrompt = convertClaudeMessages(
            request.body.messages as Parameters<typeof convertClaudeMessages>[0],
            request.body.assistant_prefill ?? '',
            useSystemPrompt,
            useTools,
            getPromptNames(request.body),
        );
        const model = String(request.body.model);
        // Unanchored to also match prefixed ids passed through proxies, e.g. 'anthropic/claude-fable-5'
        const isFableModel = /claude-fable/.test(model);
        const isFable51Model = /claude-fable-5-1/.test(model);
        const isClaude5Model = /claude-(opus-5|sonnet-5)/.test(model);
        const useThinking =
            /^claude-(3-7|opus-4|sonnet-4|haiku-4-5|opus-4-5|opus-4-6|sonnet-4-6|opus-4-7)/.test(model) ||
            isFableModel ||
            isClaude5Model;
        const useWebSearch =
            (/^claude-(3-5|3-7|opus-4|sonnet-4|haiku-4-5|opus-4-5|opus-4-6|sonnet-4-6|opus-4-7)/.test(model) ||
                isFableModel ||
                isClaude5Model) &&
            Boolean(request.body.enable_web_search);
        const isLimitedSampling = /^claude-(opus-4-1|sonnet-4-5|haiku-4-5|opus-4-5|opus-4-6|sonnet-4-6)/.test(model);
        const useVerbosity =
            /^claude-(opus-4-5|opus-4-6|sonnet-4-6|opus-4-7|opus-4-8)/.test(model) || isFableModel || isClaude5Model;
        const noPrefillModel =
            /^claude-(opus-4-6|sonnet-4-6|opus-4-7|opus-4-8)/.test(model) || isFableModel || isClaude5Model;
        const noSamplingModel = /^claude-(opus-4-7|opus-4-8)/.test(model) || isFableModel || isClaude5Model;
        const isAdaptiveModel =
            noSamplingModel || (enableAdaptiveThinking && /^claude-(opus-4-6|sonnet-4-6)/.test(model));
        let fixThinkingPrefill = false;
        const requestBody: ClaudeRequest = {
            ...(useSystemPrompt && { system: convertedPrompt.systemPrompt }),
            messages: convertedPrompt.messages,
            model: request.body.model,
            max_tokens: request.body.max_tokens,
            stop_sequences: Array.isArray(request.body.stop) ? request.body.stop : [],
            temperature: request.body.temperature,
            top_p: request.body.top_p,
            top_k: request.body.top_k,
            stream: request.body.stream,
        };
        if (useSystemPrompt && enableSystemPromptCache && convertedPrompt.systemPrompt.length) {
            convertedPrompt.systemPrompt[convertedPrompt.systemPrompt.length - 1].cache_control = {
                type: 'ephemeral',
                ttl: cacheTTL,
            };
        }
        if (useTools) {
            betaHeaders.push('tools-2024-05-16');
            requestBody.tool_choice = { type: request.body.tool_choice };
            requestBody.tools = tools.filter(isFunctionTool).map(({ function: fn }) => ({
                name: fn.name,
                description: fn.description,
                input_schema: flattenSchema(fn.parameters, request.body.chat_completion_source),
            }));

            if (enableSystemPromptCache && requestBody.tools.length) {
                requestBody.tools[requestBody.tools.length - 1].cache_control = { type: 'ephemeral', ttl: cacheTTL };
            }
        }

        // Fable 5.1 rejects forced tools, but supports native JSON outputs.
        if (request.body.json_schema) {
            if (isFable51Model) {
                requestBody.output_config = {
                    format: {
                        type: 'json_schema',
                        schema: request.body.json_schema.value,
                    },
                };
            } else {
                const jsonTool = {
                    name: request.body.json_schema.name,
                    description: request.body.json_schema.description || 'Well-formed JSON object',
                    input_schema: request.body.json_schema.value,
                };
                requestBody.tools = [...(requestBody.tools || []), jsonTool];
                requestBody.tool_choice = { type: 'tool', name: request.body.json_schema.name };
            }
        }

        if (useWebSearch) {
            const webSearchTool = [
                {
                    type: 'web_search_20250305',
                    name: 'web_search',
                },
            ];
            requestBody.tools = [...webSearchTool, ...(requestBody.tools || [])];
        }

        if (cachingAtDepth !== -1) {
            cachingAtDepthForClaude(convertedPrompt.messages, cachingAtDepth, cacheTTL);
        }

        if (enableSystemPromptCache || cachingAtDepth !== -1) {
            betaHeaders.push('prompt-caching-2024-07-31');
            betaHeaders.push('extended-cache-ttl-2025-04-11');
        }

        if (isLimitedSampling) {
            if (Number(requestBody.top_p) < 1) {
                delete requestBody.temperature;
            } else {
                delete requestBody.top_p;
            }
        }

        if (noSamplingModel) {
            delete requestBody.temperature;
            delete requestBody.top_p;
            delete requestBody.top_k;
        }

        const maxTokens = Number(requestBody.max_tokens);
        const reasoningEffort = request.body.reasoning_effort ?? '';
        const includeReasoning = Boolean(request.body.include_reasoning);
        const budgetTokens = calculateClaudeBudgetTokens(
            maxTokens,
            reasoningEffort,
            Boolean(requestBody.stream),
            isAdaptiveModel,
        );

        // Adaptive thinking: returns a string effort level (like Gemini 3)
        if (useThinking && typeof budgetTokens === 'string') {
            fixThinkingPrefill = true;
            requestBody.thinking = { type: 'adaptive' };
            if (noSamplingModel && includeReasoning) {
                requestBody.thinking.display = 'summarized';
            }
            requestBody.output_config ??= {};
            requestBody.output_config.effort = budgetTokens;
            // top_k is not allowed in adaptive mode
            delete requestBody.top_k;
        } else if (useThinking && (isFableModel || isClaude5Model) && reasoningEffort === 'auto' && includeReasoning) {
            // Fable/Claude 5 auto thinking is already enabled, but readable summaries require an explicit display request.
            fixThinkingPrefill = true;
            requestBody.thinking = { type: 'adaptive', display: 'summarized' };
        } else if (useThinking && typeof budgetTokens === 'number' && Number.isInteger(budgetTokens)) {
            // Traditional thinking: returns a numeric budget
            fixThinkingPrefill = true;
            const minThinkTokens = 1024;
            if (maxTokens <= minThinkTokens) {
                const newValue = maxTokens + minThinkTokens;
                console.warn(color.yellow(`Claude thinking requires a minimum of ${minThinkTokens} response tokens.`));
                console.info(color.blue(`Increasing response length to ${newValue}.`));
                requestBody.max_tokens = newValue;
            }
            requestBody.thinking = {
                type: 'enabled',
                budget_tokens: budgetTokens,
            };

            // NO I CAN'T SILENTLY IGNORE THE TEMPERATURE.
            delete requestBody.temperature;
            delete requestBody.top_p;
            delete requestBody.top_k;
        }

        if (
            (fixThinkingPrefill || noPrefillModel) &&
            convertedPrompt.messages.length &&
            convertedPrompt.messages[convertedPrompt.messages.length - 1].role === 'assistant'
        ) {
            convertedPrompt.messages[convertedPrompt.messages.length - 1].role = 'user';
        }

        checkPromptRoles(c, roles, convertedPrompt.messages, convertedPrompt.systemPrompt.length);

        // Verbosity = 'effort' (same values as OpenAI) - only if not already set by adaptive thinking
        if (useVerbosity && request.body.verbosity && !requestBody.output_config?.effort) {
            betaHeaders.push('effort-2025-11-24');
            requestBody.output_config ??= {};
            requestBody.output_config.effort = request.body.verbosity;
        }

        console.debug('Claude request:', requestBody);

        const generateResponse = await fetch(apiUrl + '/messages', {
            method: 'POST',
            signal,
            body: JSON.stringify(requestBody),
            headers: {
                'Content-Type': 'application/json',
                'anthropic-version': '2023-06-01',
                'x-api-key': apiKey,
                'anthropic-beta': betaHeaders.join(','),
            },
        });

        if (request.body.stream) {
            return await streamReply(c, generateResponse);
        } else {
            if (!generateResponse.ok) {
                const generateResponseText = await generateResponse.text();
                console.warn(
                    color.red(
                        `Claude API returned error: ${generateResponse.status} ${generateResponse.statusText}\n${generateResponseText}\n${divider}`,
                    ),
                );
                return send(c, tryParse(generateResponseText) ?? { error: generateResponseText }, 500);
            }

            const generateResponseJson = (await generateResponse.json()) as ClaudeResponse;
            const responseText = generateResponseJson?.content?.[0]?.text || '';
            console.debug('Claude response:', generateResponseJson);

            // Wrap it back to OAI format + save the original content
            const reply = {
                choices: [{ message: { content: responseText } }],
                content: generateResponseJson.content,
                model: generateResponseJson.model,
                usage: generateResponseJson.usage,
            };
            return send(c, reply);
        }
    } catch (error) {
        console.error(color.red(`Error communicating with Claude: ${error}\n${divider}`));
        return c.env.outgoing.headersSent ? RESPONSE_ALREADY_SENT : send(c, { error: true }, 500);
    }
}
