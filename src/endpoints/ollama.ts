import fetch from 'node-fetch';

import { createRouter, send, sendStatus } from '../routing.js';
import { getBody } from '../request-body.ts';
import { trimV1 } from '../util.ts';

/**
 * Ollama routes used by Image Captioning and Vector Storage: downloading a model, and captioning
 * with Ollama's native API.
 */
export const router = createRouter();

router.post('/download', async function (c) {
    try {
        const body = getBody<'POST /api/ollama/download'>(c);
        if (!body.name || !body.api_server) return sendStatus(c, 400);

        const name = body.name;
        const url = body.api_server.replace(/\/$/, '');
        console.debug('Pulling Ollama model:', name);

        const fetchResponse = await fetch(`${url}/api/pull`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                name,
                stream: false,
            }),
        });

        if (!fetchResponse.ok) {
            console.error('Download error:', fetchResponse.status, fetchResponse.statusText);
            return send(c, { error: true }, 500);
        }

        console.debug('Ollama pull response:', await fetchResponse.json());
        return send(c, { ok: true });
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});

router.post('/caption-image', async function (c) {
    try {
        const body = getBody<'POST /api/ollama/caption-image'>(c);
        if (!body.server_url || !body.model) {
            return sendStatus(c, 400);
        }

        console.debug('Ollama caption request:', body);
        const baseUrl = trimV1(body.server_url);

        const fetchResponse = await fetch(`${baseUrl}/api/generate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model: body.model,
                prompt: body.prompt,
                images: [body.image],
                stream: false,
            }),
        });

        if (!fetchResponse.ok) {
            const errorText = await fetchResponse.text();
            console.error('Ollama caption error:', fetchResponse.status, fetchResponse.statusText, errorText);
            return send(c, { error: true }, 500);
        }

        const data = (await fetchResponse.json()) as { response?: string } | null;
        console.debug('Ollama caption response:', data);

        const caption = data?.response || '';

        if (!caption) {
            console.error('Ollama caption is empty.');
            return send(c, { error: true }, 500);
        }

        return send(c, { caption });
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});
