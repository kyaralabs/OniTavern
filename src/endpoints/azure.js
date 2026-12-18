import fetch from 'node-fetch';

import { createRouter, getBody, getUser, sendJson, sendStatus } from '../routing.js';
import { readSecret, SECRET_KEYS } from './secrets.js';

export const router = createRouter();

router.post('/list', async (c) => {
    try {
        const key = readSecret(getUser(c).directories, SECRET_KEYS.AZURE_TTS);

        if (!key) {
            console.warn('Azure TTS API Key not set');
            return sendStatus(c, 403);
        }

        const region = getBody(c).region;

        if (!region) {
            console.warn('Azure TTS region not set');
            return sendStatus(c, 400);
        }

        const url = `https://${region}.tts.speech.microsoft.com/cognitiveservices/voices/list`;

        const response = await fetch(url, {
            method: 'GET',
            headers: {
                'Ocp-Apim-Subscription-Key': key,
            },
        });

        if (!response.ok) {
            console.warn('Azure Request failed', response.status, response.statusText);
            return sendStatus(c, 500);
        }

        const voices = await response.json();
        return sendJson(c, voices);
    } catch (error) {
        console.error('Azure Request failed', error);
        return sendStatus(c, 500);
    }
});

router.post('/generate', async (c) => {
    try {
        const key = readSecret(getUser(c).directories, SECRET_KEYS.AZURE_TTS);

        if (!key) {
            console.warn('Azure TTS API Key not set');
            return sendStatus(c, 403);
        }

        const { text, voice, region } = getBody(c);
        if (!text || !voice || !region) {
            console.warn('Missing required parameters');
            return sendStatus(c, 400);
        }

        const url = `https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`;
        const lang = String(voice).split('-').slice(0, 2).join('-');
        const escapedText = String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        const ssml = `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${lang}'><voice xml:lang='${lang}' name='${voice}'>${escapedText}</voice></speak>`;

        const response = await fetch(url, {
            method: 'POST',
            headers: {
                'Ocp-Apim-Subscription-Key': key,
                'Content-Type': 'application/ssml+xml',
                'X-Microsoft-OutputFormat': 'webm-24khz-16bit-mono-opus',
            },
            body: ssml,
        });

        if (!response.ok) {
            console.warn('Azure Request failed', response.status, response.statusText);
            return sendStatus(c, 500);
        }

        const audio = Buffer.from(await response.arrayBuffer());
        return c.body(audio, 200, { 'Content-Type': 'audio/ogg' });
    } catch (error) {
        console.error('Azure Request failed', error);
        return sendStatus(c, 500);
    }
});
