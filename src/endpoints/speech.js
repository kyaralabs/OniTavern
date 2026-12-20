import { Buffer } from 'node:buffer';
import { RESPONSE_ALREADY_SENT } from '@hono/node-server/utils/response';
import fetch from 'node-fetch';
import mime from 'mime-types';
import { createRouter, getBody, getUser, sendJson, sendStatus } from '../routing.js';
import { forwardFetchResponse } from '../util.ts';
import { readSecret, SECRET_KEYS } from './secrets.js';

export const router = createRouter();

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
