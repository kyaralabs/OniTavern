import { Buffer } from 'node:buffer';
import fetch from 'node-fetch';
import crypto from 'node:crypto';

import {
    isGeminiDeveloperTts,
    resolveGoogleTtsModel,
} from '../../public/scripts/extensions/tts/google-native-models.js';
import { type Visitor, createRouter, getUser, send, sendJson, sendStatus } from '../routing.ts';
import { getBody } from '../request-body.ts';
import type { GoogleConnection } from '../schemas/google.ts';
import { readSecret, SECRET_KEYS } from './secrets.ts';
import { GEMINI_SAFETY, VERTEX_SAFETY } from '../constants.ts';
import { getConfigValue, trimTrailingSlash } from '../util.ts';

const API_MAKERSUITE = 'https://generativelanguage.googleapis.com';
const API_VERTEX_AI = 'https://us-central1-aiplatform.googleapis.com';

/** Gemini's raw PCM is mono, 16 bits per sample. */
function createCompleteWavFile(pcmData: Buffer, sampleRate: number) {
    const dataSize = pcmData.length;
    const numChannels = 1;
    const bitsPerSample = 16;
    const header = Buffer.alloc(44);
    header.write('RIFF', 0);
    header.writeUInt32LE(36 + dataSize, 4);
    header.write('WAVE', 8);
    header.write('fmt ', 12);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(numChannels, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE((sampleRate * numChannels * bitsPerSample) / 8, 28);
    header.writeUInt16LE((numChannels * bitsPerSample) / 8, 32);
    header.writeUInt16LE(bitsPerSample, 34);
    header.write('data', 36);
    header.writeUInt32LE(dataSize, 40);
    return Buffer.concat([header, pcmData]);
}

/** The Google helpers also serve vectors and chat completions. */
export type GoogleRequest = { user: Visitor; body: GoogleConnection };
type ServiceAccount = { client_email: string; private_key: string };
type VertexAuth = { authType: 'proxy' | 'express' | 'full'; authHeader: string };
type GenerationResult = {
    candidates?: { content: { parts: { text?: string; inlineData?: { data?: string; mimeType?: string } }[] } }[];
};

export async function getVertexAIAuth(request: GoogleRequest): Promise<VertexAuth> {
    const authMode = request.body.vertexai_auth_mode || 'express';

    if (request.body.reverse_proxy) {
        return {
            authHeader: `Bearer ${request.body.proxy_password}`,
            authType: 'proxy',
        };
    }

    if (authMode === 'express') {
        const apiKey = readSecret(request.user.directories, SECRET_KEYS.VERTEXAI);
        if (apiKey) {
            return {
                authHeader: `Bearer ${apiKey}`,
                authType: 'express',
            };
        }
        throw new Error('API key is required for Vertex AI Express mode');
    } else if (authMode === 'full') {
        // Get service account JSON from backend storage
        const serviceAccountJson = readSecret(request.user.directories, SECRET_KEYS.VERTEXAI_SERVICE_ACCOUNT);

        if (serviceAccountJson) {
            try {
                const serviceAccount: ServiceAccount = JSON.parse(serviceAccountJson);
                const jwtToken = generateJWTToken(serviceAccount);
                const accessToken = await getAccessToken(jwtToken);
                return {
                    authHeader: `Bearer ${accessToken}`,
                    authType: 'full',
                };
            } catch (error) {
                console.error('Failed to authenticate with service account:', error);
                const message = error instanceof Error ? error.message : String(error);
                throw new Error(`Service account authentication failed: ${message}`, { cause: error });
            }
        }
        throw new Error('Service Account JSON is required for Vertex AI Full mode');
    }

    throw new Error(`Unsupported Vertex AI authentication mode: ${authMode}`);
}

/** Generates a JWT token for Google Cloud authentication using service account credentials. */
function generateJWTToken(serviceAccount: ServiceAccount): string {
    const now = Math.floor(Date.now() / 1000);
    const expiry = now + 3600; // 1 hour

    const header = {
        alg: 'RS256',
        typ: 'JWT',
    };

    const payload = {
        iss: serviceAccount.client_email,
        scope: 'https://www.googleapis.com/auth/cloud-platform',
        aud: 'https://oauth2.googleapis.com/token',
        iat: now,
        exp: expiry,
    };

    const headerBase64 = Buffer.from(JSON.stringify(header)).toString('base64url');
    const payloadBase64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const signatureInput = `${headerBase64}.${payloadBase64}`;

    // Create signature using private key
    const sign = crypto.createSign('RSA-SHA256');
    sign.update(signatureInput);
    const signature = sign.sign(serviceAccount.private_key, 'base64url');

    return `${signatureInput}.${signature}`;
}

async function getAccessToken(jwtToken: string) {
    const response = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
            grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
            assertion: jwtToken,
        }),
    });

    if (!response.ok) {
        const error = await response.text();
        throw new Error(`Failed to get access token: ${error}`);
    }

    const data = (await response.json()) as { access_token: string };
    return data.access_token;
}

/**
 * Extracts the project ID from a Service Account JSON object.
 * @throws If project ID is not found in the service account
 */
export function getProjectIdFromServiceAccount(serviceAccount: unknown): string {
    if (!serviceAccount || typeof serviceAccount !== 'object') {
        throw new Error('Invalid service account object');
    }

    const projectId = 'project_id' in serviceAccount ? serviceAccount.project_id : undefined;
    if (!projectId || typeof projectId !== 'string') {
        throw new Error('Project ID not found in service account JSON');
    }

    return projectId;
}

/** Generates Google API URL and headers based on request configuration */
export async function getGoogleApiConfig(request: GoogleRequest, model: string, endpoint = 'generateContent') {
    const useVertexAi = request.body.api === 'vertexai';
    const region = request.body.vertexai_region || 'us-central1';
    const apiName = useVertexAi ? 'Google Vertex AI' : 'Google AI Studio';
    const safetySettings = [...GEMINI_SAFETY, ...(useVertexAi ? VERTEX_SAFETY : [])];

    let url: string;
    const headers: Record<string, string> = {
        'Content-Type': 'application/json',
    };

    if (useVertexAi) {
        // Get authentication for Vertex AI
        const { authHeader, authType } = await getVertexAIAuth(request);

        // The global endpoint has no region prefix. A proxy supplies its own host.
        const baseUrl =
            authType === 'proxy'
                ? trimTrailingSlash(request.body.reverse_proxy || API_VERTEX_AI)
                : region === 'global'
                  ? 'https://aiplatform.googleapis.com'
                  : `https://${region}-aiplatform.googleapis.com`;
        let projectId: string | null | undefined;
        if (authType === 'express') {
            projectId = request.body.vertexai_express_project_id;
            headers['x-goog-api-key'] = authHeader.replace('Bearer ', '');
        } else {
            headers.Authorization = authHeader;
        }

        if (authType === 'full') {
            const serviceAccountJson = readSecret(request.user.directories, SECRET_KEYS.VERTEXAI_SERVICE_ACCOUNT);
            if (!serviceAccountJson) {
                throw new Error('Vertex AI Service Account JSON is missing.');
            }

            try {
                projectId = getProjectIdFromServiceAccount(JSON.parse(serviceAccountJson));
            } catch (error) {
                throw new Error('Failed to extract project ID from Service Account JSON.', { cause: error });
            }
        }

        const projectPath = projectId ? `/projects/${projectId}/locations/${region}` : '';
        url = `${baseUrl}/v1${projectPath}/publishers/google/models/${model}:${endpoint}`;
    } else {
        // Google AI Studio
        const apiKey = request.body.reverse_proxy
            ? request.body.proxy_password
            : readSecret(request.user.directories, SECRET_KEYS.MAKERSUITE);
        const apiUrl = trimTrailingSlash(request.body.reverse_proxy || API_MAKERSUITE);
        const apiVersion = getConfigValue('gemini.apiVersion', 'v1beta');
        url = `${apiUrl}/${apiVersion}/models/${model}:${endpoint}`;
        headers['x-goog-api-key'] = String(apiKey);
    }

    return { url, headers, apiName, safetySettings };
}

export const router = createRouter();

router.post('/caption-image', async (c) => {
    try {
        const request = { user: getUser(c), body: getBody<'POST /api/google/caption-image'>(c) };
        const mimeType = request.body.image.split(';')[0].split(':')[1];
        const base64Data = request.body.image.split(',')[1];
        const model = request.body.model || 'gemini-2.0-flash';
        const { url, headers, apiName, safetySettings } = await getGoogleApiConfig(request, model);

        const body = {
            contents: [
                {
                    role: 'user',
                    parts: [
                        { text: request.body.prompt },
                        {
                            inlineData: {
                                mimeType,
                                data: base64Data,
                            },
                        },
                    ],
                },
            ],
            safetySettings,
        };

        console.debug(`${apiName} captioning request`, model, body);

        const result = await fetch(url, {
            body: JSON.stringify(body),
            method: 'POST',
            headers,
        });

        if (!result.ok) {
            const error = await result.json();
            console.error(`${apiName} API returned error: ${result.status} ${result.statusText}`, error);
            return sendJson(c, { error: true }, 500);
        }

        const data = (await result.json()) as GenerationResult | null;
        console.info(`${apiName} captioning response`, data);

        const candidates = data?.candidates;
        if (!candidates) {
            return send(c, 'No candidates found, image was most likely filtered.', 500);
        }

        const caption = candidates[0].content.parts[0].text;
        if (!caption) {
            return send(c, 'No caption found', 500);
        }

        return sendJson(c, { caption });
    } catch (error) {
        console.error(error);
        return send(c, 'Internal server error', 500);
    }
});

// Gemini native TTS voices from https://ai.google.dev/gemini-api/docs/speech-generation#voices
const voices = [
    ['Zephyr', 'Bright'],
    ['Puck', 'Upbeat'],
    ['Charon', 'Informative'],
    ['Kore', 'Firm'],
    ['Fenrir', 'Excitable'],
    ['Leda', 'Youthful'],
    ['Orus', 'Firm'],
    ['Aoede', 'Breezy'],
    ['Callirhoe', 'Easy-going'],
    ['Autonoe', 'Bright'],
    ['Enceladus', 'Breathy'],
    ['Iapetus', 'Clear'],
    ['Umbriel', 'Easy-going'],
    ['Algieba', 'Smooth'],
    ['Despina', 'Smooth'],
    ['Erinome', 'Clear'],
    ['Algenib', 'Gravelly'],
    ['Rasalgethi', 'Informative'],
    ['Laomedeia', 'Upbeat'],
    ['Achernar', 'Soft'],
    ['Alnilam', 'Firm'],
    ['Schedar', 'Even'],
    ['Gacrux', 'Mature'],
    ['Pulcherrima', 'Forward'],
    ['Achird', 'Friendly'],
    ['Zubenelgenubi', 'Casual'],
    ['Vindemiatrix', 'Gentle'],
    ['Sadachbia', 'Lively'],
    ['Sadaltager', 'Knowledgeable'],
    ['Sulafat', 'Warm'],
].map(([name, description]) => ({ name, voice_id: name, lang: 'en-US', description }));

router.post('/list-native-voices', (c) => {
    try {
        return sendJson(c, { voices });
    } catch (error) {
        console.error('Failed to return Google TTS voices:', error);
        return sendStatus(c, 500);
    }
});

router.post('/generate-native-tts', async (c) => {
    try {
        const request = { user: getUser(c), body: getBody<'POST /api/google/generate-native-tts'>(c) };
        const { text, voice, api, reverse_proxy } = request.body;
        const model = resolveGoogleTtsModel(request.body.model, api, reverse_proxy);
        const { url, headers, apiName, safetySettings } = await getGoogleApiConfig(request, model);

        console.debug(`${apiName} TTS request`, { model, text, voice });

        const requestBody = {
            contents: [
                {
                    role: 'user',
                    parts: [{ text }],
                },
            ],
            generationConfig: {
                responseModalities: ['AUDIO'],
                speechConfig: {
                    voiceConfig: {
                        prebuiltVoiceConfig: {
                            voiceName: voice,
                        },
                    },
                },
            },
            safetySettings: isGeminiDeveloperTts(api, reverse_proxy) ? undefined : safetySettings,
        };

        const result = await fetch(url, {
            method: 'POST',
            headers,
            body: JSON.stringify(requestBody),
        });

        if (!result.ok) {
            const errorText = await result.text();
            console.error(`${apiName} TTS API error: ${result.status} ${result.statusText}`, errorText);
            const failure: { error?: { message?: string } } = JSON.parse(errorText);
            const errorMessage = failure.error?.message || 'TTS generation failed.';
            return sendJson(c, { error: errorMessage }, result.status);
        }

        const data = (await result.json()) as GenerationResult | null;
        const audioPart = data?.candidates?.[0]?.content?.parts?.[0];
        const audioData = audioPart?.inlineData?.data;
        const mimeType = audioPart?.inlineData?.mimeType;

        if (!audioData) {
            return sendJson(c, { error: 'No audio data found in response' }, 500);
        }

        const audioBuffer = Buffer.from(audioData, 'base64');

        // Wrap raw PCM in a WAV header and pass other formats through unchanged.
        if (mimeType && mimeType.toLowerCase().includes('audio/l16')) {
            const rateMatch = mimeType.match(/rate=(\d+)/);
            const sampleRate = rateMatch ? parseInt(rateMatch[1], 10) : 24000;
            return c.body(createCompleteWavFile(audioBuffer, sampleRate), 200, { 'Content-Type': 'audio/wav' });
        }

        return c.body(audioBuffer, 200, { 'Content-Type': mimeType || 'application/octet-stream' });
    } catch (error) {
        console.error('Google TTS generation failed:', error);
        return sendJson(c, { error: 'Internal server error during TTS generation' }, 500);
    }
});

router.post('/generate-image', async (c) => {
    try {
        const request = { user: getUser(c), body: getBody<'POST /api/google/generate-image'>(c) };
        const model = request.body.model || 'imagen-3.0-generate-002';
        const { url, headers, apiName } = await getGoogleApiConfig(request, model, 'predict');

        // AI Studio is stricter than Vertex AI.
        const isVertex = request.body.api === 'vertexai';
        const isDeprecated = model.startsWith('imagegeneration');
        // Get person generation setting from config
        const personGeneration = getConfigValue('gemini.image.personGeneration', 'allow_adult');

        const requestBody = {
            instances: [
                {
                    prompt: request.body.prompt || '',
                },
            ],
            parameters: {
                sampleCount: 1,
                seed: isVertex ? Number(request.body.seed ?? Math.floor(Math.random() * 1000000)) : undefined,
                enhancePrompt: isVertex ? Boolean(request.body.enhance ?? false) : undefined,
                negativePrompt: isVertex ? request.body.negative_prompt || undefined : undefined,
                aspectRatio: String(request.body.aspect_ratio || '1:1'),
                personGeneration: !isDeprecated && personGeneration ? personGeneration : undefined,
                language: isVertex ? 'auto' : undefined,
                safetySetting: !isDeprecated ? (isVertex ? 'block_only_high' : 'block_low_and_above') : undefined,
                addWatermark: isVertex ? false : undefined,
                outputOptions: {
                    mimeType: 'image/jpeg',
                    compressionQuality: 100,
                },
            },
        };

        console.debug(`${apiName} image generation request:`, model, requestBody);

        const result = await fetch(url, {
            method: 'POST',
            headers,
            body: JSON.stringify(requestBody),
        });

        if (!result.ok) {
            const errorText = await result.text();
            console.warn(`${apiName} image generation error: ${result.status} ${result.statusText}`, errorText);
            return send(c, 'Image generation request failed', 500);
        }

        const data = (await result.json()) as { predictions?: { bytesBase64Encoded?: string }[] } | null;
        const imagePart = data?.predictions?.[0]?.bytesBase64Encoded;

        if (!imagePart) {
            console.warn(`${apiName} image generation error: No image data found in response`);
            return send(c, 'No image data found in response', 500);
        }

        return sendJson(c, { image: imagePart });
    } catch (error) {
        console.error('Google Image generation failed:', error);
        return sendStatus(c, 500);
    }
});
