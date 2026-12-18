import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import { RESPONSE_ALREADY_SENT } from '@hono/node-server/utils/response';
import fetch from 'node-fetch';
import mime from 'mime-types';
import { createRouter, getBody, getUpload, getUser, sendJson, sendStatus } from '../routing.js';
import { forwardFetchResponse } from '../util.js';
import { readSecret, SECRET_KEYS } from './secrets.js';

export const router = createRouter();

router.post('/pollinations/voices', async (c) => {
    try {
        const model = getBody(c).model || 'openai-audio';

        const response = await fetch('https://gen.pollinations.ai/text/models');

        if (!response.ok) {
            throw new Error('Failed to fetch Pollinations models');
        }

        const data = await response.json();

        if (!Array.isArray(data)) {
            throw new Error('Invalid data format received from Pollinations');
        }

        const audioModelData = data.find((m) => m.name === model || m.aliases?.includes(model));
        if (!audioModelData || !Array.isArray(audioModelData.voices)) {
            throw new Error('No voices found for the specified model');
        }

        const voices = audioModelData.voices;
        return sendJson(c, voices);
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});

router.post('/pollinations/generate', async (c) => {
    try {
        const key = readSecret(getUser(c).directories, SECRET_KEYS.POLLINATIONS);
        if (!key) {
            console.warn('No API key saved for Pollinations TTS.');
            return sendStatus(c, 400);
        }

        const body = getBody(c);
        const text = body.text;
        const model = body.model || 'openai-audio';
        const voice = body.voice || 'alloy';

        console.debug('Pollinations TTS request', { text, model, voice });

        const response = await fetch('https://gen.pollinations.ai/v1/chat/completions', {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${key}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                model: model,
                stream: false,
                modalities: ['text', 'audio'],
                seed: Math.floor(Math.random() * Math.pow(2, 32)),
                audio: {
                    format: 'mp3',
                    voice: voice,
                },
                messages: [
                    {
                        role: 'user',
                        content: text,
                    },
                ],
            }),
        });

        if (!response.ok) {
            const text = await response.text();
            throw new Error(`Failed to generate audio from Pollinations: ${text}`);
        }

        /** @type {any} */
        const data = await response.json();
        const audioData = data?.choices?.[0]?.message?.audio?.data;

        if (!audioData) {
            console.warn('Pollinations TTS audio data is missing from the response');
            return sendStatus(c, 500);
        }

        return c.body(Buffer.from(audioData, 'base64'), 200, { 'Content-Type': 'audio/mpeg' });
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});

router.post('/elevenlabs/voices', async (c) => {
    try {
        const apiKey = readSecret(getUser(c).directories, SECRET_KEYS.ELEVENLABS);
        if (!apiKey) {
            console.warn('ElevenLabs API key not found');
            return sendStatus(c, 400);
        }

        const response = await fetch('https://api.elevenlabs.io/v1/voices', {
            headers: {
                'xi-api-key': apiKey,
            },
        });

        if (!response.ok) {
            const text = await response.text();
            console.warn(`ElevenLabs voices fetch failed: HTTP ${response.status} - ${text}`);
            return sendStatus(c, 500);
        }

        const responseJson = await response.json();
        return sendJson(c, responseJson);
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});

router.post('/elevenlabs/voice-settings', async (c) => {
    try {
        const apiKey = readSecret(getUser(c).directories, SECRET_KEYS.ELEVENLABS);
        if (!apiKey) {
            console.warn('ElevenLabs API key not found');
            return sendStatus(c, 400);
        }

        const response = await fetch('https://api.elevenlabs.io/v1/voices/settings/default', {
            headers: {
                'xi-api-key': apiKey,
            },
        });

        if (!response.ok) {
            const text = await response.text();
            console.warn(`ElevenLabs voice settings fetch failed: HTTP ${response.status} - ${text}`);
            return sendStatus(c, 500);
        }
        const responseJson = await response.json();
        return sendJson(c, responseJson);
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});

router.post('/elevenlabs/synthesize', async (c) => {
    try {
        const apiKey = readSecret(getUser(c).directories, SECRET_KEYS.ELEVENLABS);
        if (!apiKey) {
            console.warn('ElevenLabs API key not found');
            return sendStatus(c, 400);
        }

        const { voiceId, request } = getBody(c);

        if (!voiceId || !request) {
            console.warn('ElevenLabs synthesis request missing voiceId or request body');
            return sendStatus(c, 400);
        }

        console.debug('ElevenLabs TTS request:', request);

        const response = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`, {
            method: 'POST',
            headers: {
                'xi-api-key': apiKey,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(request),
        });

        if (!response.ok) {
            const text = await response.text();
            console.warn(`ElevenLabs synthesis failed: HTTP ${response.status} - ${text}`);
            return sendStatus(c, 500);
        }

        c.env.outgoing.setHeader('Content-Type', 'audio/mpeg');
        await forwardFetchResponse(response, c.env.outgoing);
        return RESPONSE_ALREADY_SENT;
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});

router.post('/elevenlabs/history', async (c) => {
    try {
        const apiKey = readSecret(getUser(c).directories, SECRET_KEYS.ELEVENLABS);
        if (!apiKey) {
            console.warn('ElevenLabs API key not found');
            return sendStatus(c, 400);
        }

        const response = await fetch('https://api.elevenlabs.io/v1/history', {
            headers: {
                'xi-api-key': apiKey,
            },
        });

        if (!response.ok) {
            const text = await response.text();
            console.warn(`ElevenLabs history fetch failed: HTTP ${response.status} - ${text}`);
            return sendStatus(c, 500);
        }

        const responseJson = await response.json();
        return sendJson(c, responseJson);
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});

router.post('/elevenlabs/history-audio', async (c) => {
    try {
        const apiKey = readSecret(getUser(c).directories, SECRET_KEYS.ELEVENLABS);
        if (!apiKey) {
            console.warn('ElevenLabs API key not found');
            return sendStatus(c, 400);
        }

        const { historyItemId } = getBody(c);
        if (!historyItemId) {
            console.warn('ElevenLabs history audio request missing historyItemId');
            return sendStatus(c, 400);
        }

        console.debug('ElevenLabs history audio request for ID:', historyItemId);

        const response = await fetch(`https://api.elevenlabs.io/v1/history/${historyItemId}/audio`, {
            headers: {
                'xi-api-key': apiKey,
            },
        });

        if (!response.ok) {
            const text = await response.text();
            console.warn(`ElevenLabs history audio fetch failed: HTTP ${response.status} - ${text}`);
            return sendStatus(c, 500);
        }

        c.env.outgoing.setHeader('Content-Type', 'audio/mpeg');
        await forwardFetchResponse(response, c.env.outgoing);
        return RESPONSE_ALREADY_SENT;
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});

router.post('/elevenlabs/voices/add', async (c) => {
    try {
        const apiKey = readSecret(getUser(c).directories, SECRET_KEYS.ELEVENLABS);
        if (!apiKey) {
            console.warn('ElevenLabs API key not found');
            return sendStatus(c, 400);
        }

        const { name, description, labels, files } = getBody(c);

        const formData = new FormData();
        formData.append('name', name || 'Custom Voice');
        formData.append('description', description || 'Uploaded via SillyTavern');
        formData.append('labels', labels || '');

        for (const fileData of files || []) {
            const [mimeType, base64Data] = /^data:(.+);base64,(.+)$/.exec(fileData)?.slice(1) || [];
            if (!mimeType || !base64Data) {
                console.warn('Invalid audio file data provided for ElevenLabs voice upload');
                continue;
            }
            const buffer = Buffer.from(base64Data, 'base64');
            formData.append(
                'files',
                new Blob([buffer], { type: mimeType }),
                `audio.${mime.extension(mimeType) || 'wav'}`,
            );
        }

        console.debug('ElevenLabs voice upload request:', { name, description, labels, files: files?.length || 0 });

        const response = await fetch('https://api.elevenlabs.io/v1/voices/add', {
            method: 'POST',
            headers: {
                'xi-api-key': apiKey,
            },
            body: formData,
        });

        if (!response.ok) {
            const text = await response.text();
            console.warn(`ElevenLabs voice upload failed: HTTP ${response.status} - ${text}`);
            return sendStatus(c, 500);
        }

        const responseJson = await response.json();
        return sendJson(c, responseJson);
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});

router.post('/elevenlabs/recognize', async (c) => {
    try {
        const apiKey = readSecret(getUser(c).directories, SECRET_KEYS.ELEVENLABS);
        if (!apiKey) {
            console.warn('ElevenLabs API key not found');
            return sendStatus(c, 400);
        }

        const file = getUpload(c);
        if (!file) {
            console.warn('No audio file found');
            return sendStatus(c, 400);
        }

        console.info('Processing audio file with ElevenLabs', file.path);
        const formData = new FormData();
        formData.append('file', await fs.openAsBlob(file.path, { type: 'audio/wav' }), 'audio.wav');
        formData.append('model_id', getBody(c).model);

        const response = await fetch('https://api.elevenlabs.io/v1/speech-to-text', {
            method: 'POST',
            headers: {
                'xi-api-key': apiKey,
            },
            body: formData,
        });

        if (!response.ok) {
            const text = await response.text();
            console.warn(`ElevenLabs speech recognition failed: HTTP ${response.status} - ${text}`);
            return sendStatus(c, 500);
        }

        fs.unlinkSync(file.path);
        const responseJson = await response.json();
        console.debug('ElevenLabs speech recognition response:', responseJson);
        return sendJson(c, responseJson);
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});
