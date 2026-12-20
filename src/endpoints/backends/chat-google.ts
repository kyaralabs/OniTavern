import util from 'node:util';
import { RESPONSE_ALREADY_SENT } from '@hono/node-server/utils/response';
import fetch from 'node-fetch';
import { type Context, send } from '../../routing.js';
import { readSecret, SECRET_KEYS } from '../secrets.ts';
import * as API from './chat-urls.ts';
import { CHAT_COMPLETION_SOURCES, GEMINI_SAFETY, VERTEX_SAFETY } from '../../constants.ts';
import { disconnectSignal, getConfigValue, tryParse } from '../../util.ts';
import { convertGooglePrompt, getPromptNames, calculateGoogleBudgetTokens } from '../../prompt-converters.ts';
import { getVertexAIAuth, getProjectIdFromServiceAccount } from '../google.ts';
import {
    type ChatRequest,
    type ChatBody,
    type ChatTool,
    type FunctionTool,
    isFunctionTool,
    streamReply,
    promptRoles,
    checkPromptRoles,
} from './chat-request.ts';

type ThinkingConfig = { includeThoughts: boolean; thinkingBudget?: number; thinkingLevel?: string };
type GenerationConfig = {
    stopSequences?: ChatBody['stop'];
    candidateCount?: number;
    maxOutputTokens: ChatBody['max_tokens'];
    temperature?: ChatBody['temperature'];
    topP?: ChatBody['top_p'];
    topK?: ChatBody['top_k'];
    responseMimeType?: string;
    responseSchema?: unknown;
    seed: ChatBody['seed'];
    responseModalities?: string[];
    imageConfig?: { imageSize?: string; aspectRatio?: string };
    thinkingConfig?: ThinkingConfig;
};
type FunctionCallingConfig = { mode: 'NONE' | 'ANY' | 'AUTO'; allowedFunctionNames?: string[] };
type GooglePrompt = ReturnType<typeof convertGooglePrompt>;
type GeminiRequest = {
    contents: GooglePrompt['contents'];
    safetySettings: typeof GEMINI_SAFETY;
    generationConfig: GenerationConfig;
    systemInstruction?: GooglePrompt['system_instruction'];
    tools?: Record<string, unknown>[];
    toolConfig?: { functionCallingConfig: FunctionCallingConfig };
};
type Content = { parts?: { text?: string; thought?: boolean; functionCall?: unknown; inlineData?: unknown }[] };
type GeminiResponse = {
    candidates?: { content?: Content; output?: Content | string }[];
    promptFeedback?: { blockReason?: string };
    modelVersion?: string;
    usageMetadata?: unknown;
};

export async function sendMakerSuiteRequest(request: ChatRequest, c: Context) {
    const useVertexAi = request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.VERTEXAI;
    const apiName = useVertexAi ? 'Google Vertex AI' : 'Google AI Studio';
    let apiUrl: URL;
    let apiKey: string | null | undefined;

    let vertexAuth: Awaited<ReturnType<typeof getVertexAIAuth>> | undefined;

    if (useVertexAi) {
        apiUrl = new URL(request.body.reverse_proxy || API.VERTEX_AI);

        try {
            vertexAuth = await getVertexAIAuth(request);
            console.debug(`Using Vertex AI authentication type: ${vertexAuth.authType}`);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            console.warn(`${apiName} authentication failed: ${message}`);
            return send(c, { error: true, message }, 400);
        }
    } else {
        apiUrl = new URL(request.body.reverse_proxy || API.MAKERSUITE);
        apiKey = request.body.reverse_proxy
            ? request.body.proxy_password
            : readSecret(request.user.directories, SECRET_KEYS.MAKERSUITE, request.body.secret_id);

        if (!request.body.reverse_proxy && !apiKey) {
            console.warn(`${apiName} API key is missing.`);
            return send(c, { error: true }, 400);
        }
    }

    const model = String(request.body.model);
    const stream = Boolean(request.body.stream);
    const enableWebSearch = Boolean(request.body.enable_web_search);
    const requestImages = Boolean(request.body.request_images);
    const reasoningEffort = String(request.body.reasoning_effort);
    const includeReasoning = Boolean(request.body.include_reasoning);
    const aspectRatio = String(request.body.request_image_aspect_ratio);
    const imageSize = String(request.body.request_image_resolution);
    const isGemma3 = /gemma-3/.test(model);
    const isLearnLM = model.includes('learnlm');

    const responseMimeType =
        request.body.responseMimeType ?? (request.body.json_schema ? 'application/json' : undefined);
    const responseSchema = request.body.responseSchema ?? request.body.json_schema?.value;

    const generationConfig: GenerationConfig = {
        stopSequences: request.body.stop,
        candidateCount: 1,
        maxOutputTokens: request.body.max_tokens,
        temperature: request.body.temperature,
        topP: request.body.top_p,
        topK: request.body.top_k || undefined,
        responseMimeType,
        responseSchema,
        seed: request.body.seed,
    };

    function getGeminiBody() {
        const imageGenerationModels = [
            'gemini-2.0-flash-exp',
            'gemini-2.0-flash-exp-image-generation',
            'gemini-2.0-flash-preview-image-generation',
            'gemini-2.5-flash-image-preview',
            'gemini-2.5-flash-image',
            'gemini-3-pro-image',
            'gemini-3.1-flash-image',
        ];

        const isThinkingConfigModel = (m: string) =>
            (/^gemini-2.5-(flash|pro)/.test(m) && !/-image(-preview)?$/.test(m)) ||
            /^gemini-3[.\d]*-(flash|pro)/.test(m);
        const isImageSizeModel = (m: string) => /^gemini-3/.test(m);
        // https://ai.google.dev/gemini-api/docs/latest-model#api-changes-and-parameter-updates
        const noSamplingModel = /gemini-3\.[67]-flash|gemini-3\.5-flash-lite/.test(model);

        const noSearchModels = [
            'gemini-2.0-flash-lite',
            'gemini-2.0-flash-lite-001',
            'gemini-2.0-flash-lite-preview-02-05',
            'gemini-robotics-er-1.5-preview',
        ];

        if (!Array.isArray(generationConfig.stopSequences) || !generationConfig.stopSequences.length) {
            delete generationConfig.stopSequences;
        }

        if (noSamplingModel) {
            delete generationConfig.temperature;
            delete generationConfig.topP;
            delete generationConfig.topK;
            delete generationConfig.candidateCount;
        }

        const enableImageModality = requestImages && imageGenerationModels.includes(model);
        const enableImageConfig = enableImageModality && (aspectRatio || imageSize);
        if (enableImageModality) {
            generationConfig.responseModalities = ['text', 'image'];
            if (enableImageConfig) {
                generationConfig.imageConfig = {};
                if (imageSize && isImageSizeModel(model)) {
                    generationConfig.imageConfig.imageSize = imageSize;
                }
                if (aspectRatio) {
                    generationConfig.imageConfig.aspectRatio = aspectRatio;
                }
            }
        }

        const useSystemPrompt = !enableImageModality && !isGemma3 && Boolean(request.body.use_sysprompt);

        const tools: Record<string, unknown>[] = [];
        const roles = promptRoles(request.body.messages);
        const prompt = convertGooglePrompt(
            request.body.messages as Parameters<typeof convertGooglePrompt>[0],
            model,
            useSystemPrompt,
            getPromptNames(request.body),
        );
        checkPromptRoles(c, roles, prompt.contents, prompt.system_instruction.parts.length);
        const safetySettings = [...GEMINI_SAFETY, ...(useVertexAi ? VERTEX_SAFETY : [])];

        if (request.body.tools?.length && !enableImageModality && !isGemma3) {
            const functionDeclarations: FunctionTool['function'][] = [];
            const customTools: Record<string, unknown>[] = [];
            for (const tool of request.body.tools as ChatTool[]) {
                if (isFunctionTool(tool)) {
                    if (tool.function.parameters?.$schema) {
                        delete tool.function.parameters.$schema;
                    }
                    if (
                        tool.function.parameters?.properties &&
                        Object.keys(tool.function.parameters.properties).length === 0
                    ) {
                        delete tool.function.parameters;
                    }
                    functionDeclarations.push(tool.function);
                } else if (tool[tool.type]) {
                    customTools.push({ [tool.type]: tool[tool.type] });
                }
            }
            if (functionDeclarations.length > 0) {
                tools.push({ function_declarations: functionDeclarations });
            }
            // Custom tools are only supported when no function calling is present
            if (functionDeclarations.length === 0 && customTools.length > 0) {
                tools.push(...customTools);
            }
        }

        if (enableWebSearch && !enableImageModality && !isGemma3 && !isLearnLM && !noSearchModels.includes(model)) {
            // Tool use with function calling is unsupported
            if (!tools.some((t) => t.function_declarations)) {
                tools.push({ google_search: {} });
            }
        }

        if (isThinkingConfigModel(model)) {
            const thinkingConfig: ThinkingConfig = { includeThoughts: includeReasoning };

            const thinkingBudget = calculateGoogleBudgetTokens(
                Number(generationConfig.maxOutputTokens),
                reasoningEffort,
                model,
            );
            if (typeof thinkingBudget === 'number' && Number.isInteger(thinkingBudget)) {
                thinkingConfig.thinkingBudget = thinkingBudget;
            }

            if (typeof thinkingBudget === 'string' && thinkingBudget.length > 0) {
                thinkingConfig.thinkingLevel = thinkingBudget;
            }

            // Vertex doesn't allow mixing disabled thinking with includeThoughts
            if (useVertexAi && thinkingBudget === 0 && thinkingConfig.includeThoughts) {
                console.info(
                    'Thinking budget is 0, but includeThoughts is true. Thoughts will not be included in the response.',
                );
                thinkingConfig.includeThoughts = false;
            }

            generationConfig.thinkingConfig = thinkingConfig;
        }

        const body: GeminiRequest = {
            contents: prompt.contents,
            safetySettings,
            generationConfig,
        };

        if (useSystemPrompt && prompt.system_instruction.parts.length) {
            body.systemInstruction = prompt.system_instruction;
        }

        if (tools.length) {
            body.tools = tools;

            const toolChoice = request.body.tool_choice as string | { function?: { name?: string } } | null | undefined;
            let functionCallingConfig: FunctionCallingConfig | undefined;

            // Translate OpenAI's `tool_choice` to Gemini's `functionCallingConfig`
            if (typeof toolChoice === 'string') {
                switch (toolChoice) {
                    case 'none':
                        functionCallingConfig = { mode: 'NONE' };
                        break;
                    case 'required':
                        functionCallingConfig = { mode: 'ANY' };
                        break;
                    case 'auto':
                        functionCallingConfig = { mode: 'AUTO' };
                        break;
                }
            } else if (typeof toolChoice === 'object' && toolChoice?.function?.name) {
                // Force a specific function call
                functionCallingConfig = {
                    mode: 'ANY',
                    allowedFunctionNames: [toolChoice.function.name],
                };
            }

            if (functionCallingConfig) {
                body.toolConfig = { functionCallingConfig };
            }
        }

        return body;
    }

    const body = getGeminiBody();
    console.debug(`${apiName} request:`, body);

    try {
        const signal = disconnectSignal(c.env.outgoing);

        const apiVersion = getConfigValue('gemini.apiVersion', 'v1beta');
        const responseType = stream ? 'streamGenerateContent' : 'generateContent';

        let url;
        const headers: Record<string, string> = {
            'Content-Type': 'application/json',
        };

        if (vertexAuth) {
            const { authType, authHeader } = vertexAuth;
            if (authType === 'express') {
                // For Express mode (API key authentication), use the key parameter
                const keyParam = authHeader.replace('Bearer ', '');
                const region = request.body.vertexai_region || 'us-central1';
                const projectId = request.body.vertexai_express_project_id;
                const baseUrl =
                    region === 'global'
                        ? 'https://aiplatform.googleapis.com'
                        : `https://${region}-aiplatform.googleapis.com`;
                url = projectId
                    ? `https://aiplatform.googleapis.com/v1/projects/${projectId}/locations/${region}/publishers/google/models/${model}:${responseType}?key=${keyParam}${stream ? '&alt=sse' : ''}`
                    : `${baseUrl}/v1/publishers/google/models/${model}:${responseType}?key=${keyParam}${stream ? '&alt=sse' : ''}`;
            } else if (authType === 'full') {
                // For Full mode (service account authentication), use project-specific URL
                // Get project ID from Service Account JSON
                const serviceAccountJson = readSecret(
                    request.user.directories,
                    SECRET_KEYS.VERTEXAI_SERVICE_ACCOUNT,
                    request.body.secret_id,
                );
                if (!serviceAccountJson) {
                    console.warn('Vertex AI Service Account JSON is missing.');
                    return send(c, { error: true }, 400);
                }

                let projectId;
                try {
                    const serviceAccount = JSON.parse(serviceAccountJson);
                    projectId = getProjectIdFromServiceAccount(serviceAccount);
                } catch (error) {
                    console.error('Failed to extract project ID from Service Account JSON:', error);
                    return send(c, { error: true }, 400);
                }
                const region = request.body.vertexai_region || 'us-central1';
                // Handle global region differently - no region prefix in hostname
                if (region === 'global') {
                    url = `https://aiplatform.googleapis.com/v1/projects/${projectId}/locations/${region}/publishers/google/models/${model}:${responseType}${stream ? '?alt=sse' : ''}`;
                } else {
                    url = `https://${region}-aiplatform.googleapis.com/v1/projects/${projectId}/locations/${region}/publishers/google/models/${model}:${responseType}${stream ? '?alt=sse' : ''}`;
                }
                headers.Authorization = authHeader;
            } else {
                // For proxy mode, use the original URL with Authorization header
                url = `${apiUrl.toString().replace(/\/$/, '')}/v1/publishers/google/models/${model}:${responseType}${stream ? '?alt=sse' : ''}`;
                headers.Authorization = authHeader;
            }
        } else {
            url = `${apiUrl.toString().replace(/\/$/, '')}/${apiVersion}/models/${model}:${responseType}?key=${apiKey}${stream ? '&alt=sse' : ''}`;
        }

        const generateResponse = await fetch(url, {
            body: JSON.stringify(body),
            method: 'POST',
            headers: headers,
            signal,
        });

        if (stream) {
            return await streamReply(c, generateResponse);
        } else {
            if (!generateResponse.ok) {
                const errorText = await generateResponse.text();
                console.warn(
                    `${apiName} API returned error: ${generateResponse.status} ${generateResponse.statusText} ${errorText}`,
                );
                const errorJson = tryParse(errorText) ?? { error: errorText };
                return send(c, errorJson, 500);
            }

            const generateResponseJson = (await generateResponse.json()) as GeminiResponse;

            const candidates = generateResponseJson?.candidates;
            if (!candidates || candidates.length === 0) {
                let message = `${apiName} API returned no candidate`;
                console.warn(message, generateResponseJson);
                if (generateResponseJson?.promptFeedback?.blockReason) {
                    message += `\nPrompt was blocked due to : ${generateResponseJson.promptFeedback.blockReason}`;
                }
                return send(c, { error: { message } });
            }

            const responseContent = candidates[0].content ?? candidates[0].output;
            const parts = candidates[0].content?.parts ?? [];
            const functionCall = parts.some((part) => part.functionCall);
            const inlineData = parts.some((part) => part.inlineData);
            console.debug(`${apiName} response:`, util.inspect(generateResponseJson, { depth: 5, colors: true }));

            const responseText =
                typeof responseContent === 'string'
                    ? responseContent
                    : responseContent?.parts
                          ?.filter((part) => !part.thought)
                          ?.map((part) => part.text)
                          ?.join('\n\n');
            if (!responseText && !functionCall && !inlineData) {
                const message = `${apiName} Candidate text empty`;
                console.warn(message, generateResponseJson);
                return send(c, { error: { message } });
            }

            // Wrap it back to OAI format (responseContent includes thought signatures in parts array)
            const reply = {
                choices: [{ message: { content: responseText } }],
                responseContent,
                modelVersion: generateResponseJson.modelVersion,
                usageMetadata: generateResponseJson.usageMetadata,
            };
            return send(c, reply);
        }
    } catch (error) {
        console.error(`Error communicating with ${apiName} API:`, error);
        return c.env.outgoing.headersSent ? RESPONSE_ALREADY_SENT : send(c, { error: true }, 500);
    }
}
