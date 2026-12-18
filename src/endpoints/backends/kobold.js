import fs from 'node:fs';
import fetch from 'node-fetch';

import { setAdditionalHeadersByType } from '../../additional-headers.js';
import { TEXTGEN_TYPES } from '../../constants.js';
import { createRouter, getBody, getUpload, getUser, send, sendJson, sendStatus } from '../../routing.js';

export const router = createRouter();

router.post('/transcribe-audio', async (c) => {
    try {
        const server = getBody(c).server;

        if (!server) {
            console.error('Server is not set');
            return sendStatus(c, 400);
        }

        const file = getUpload(c);
        if (!file) {
            console.error('No audio file found');
            return sendStatus(c, 400);
        }

        console.debug('Transcribing audio with KoboldCpp', server);

        const fileBase64 = fs.readFileSync(file.path).toString('base64');
        fs.unlinkSync(file.path);

        const headers = {};
        setAdditionalHeadersByType(headers, TEXTGEN_TYPES.KOBOLDCPP, server, getUser(c).directories);

        const url = new URL(server);
        url.pathname = '/api/extra/transcribe';

        const result = await fetch(url, {
            method: 'POST',
            headers: {
                ...headers,
            },
            body: JSON.stringify({
                prompt: '',
                audio_data: fileBase64,
            }),
        });

        if (!result.ok) {
            const text = await result.text();
            console.error('KoboldCpp request failed', result.statusText, text);
            return send(c, text, 500);
        }

        const data = await result.json();
        console.debug('KoboldCpp transcription response', data);
        return sendJson(c, data);
    } catch (error) {
        console.error('KoboldCpp transcription failed', error);
        return send(c, 'Internal server error', 500);
    }
});

router.post('/embed', async (c) => {
    try {
        const { server, items } = getBody(c);

        if (!server) {
            console.warn('KoboldCpp URL is not set');
            return sendStatus(c, 400);
        }

        const headers = {};
        setAdditionalHeadersByType(headers, TEXTGEN_TYPES.KOBOLDCPP, server, getUser(c).directories);

        const embeddingsUrl = new URL(server);
        embeddingsUrl.pathname = '/api/extra/embeddings';

        const embeddingsResult = await fetch(embeddingsUrl, {
            method: 'POST',
            headers: {
                ...headers,
            },
            body: JSON.stringify({
                input: items,
            }),
        });

        /** @type {any} */
        const data = await embeddingsResult.json();

        if (!Array.isArray(data?.data)) {
            console.warn('KoboldCpp API response was not an array');
            return sendStatus(c, 500);
        }

        const model = data.model || 'unknown';
        const embeddings = data.data
            .map((x) => (Array.isArray(x) ? x[0] : x))
            .sort((a, b) => a.index - b.index)
            .map((x) => x.embedding);
        return sendJson(c, { model, embeddings });
    } catch (error) {
        console.error('KoboldCpp embedding failed', error);
        return send(c, 'Internal server error', 500);
    }
});
