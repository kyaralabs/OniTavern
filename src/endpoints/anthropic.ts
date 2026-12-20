import fetch from 'node-fetch';

import { createRouter, getUser, send, sendJson } from '../routing.ts';
import { getBody } from '../request-body.ts';
import { readSecret, SECRET_KEYS } from './secrets.ts';

export const router = createRouter();

router.post('/caption-image', async (c) => {
    try {
        const requestBody = getBody<'POST /api/anthropic/caption-image'>(c);
        const mimeType = requestBody.image.split(';')[0].split(':')[1];
        const base64Data = requestBody.image.split(',')[1];
        const baseUrl = requestBody.reverse_proxy || 'https://api.anthropic.com/v1';
        const url = `${baseUrl}/messages`;
        const body = {
            model: requestBody.model,
            messages: [
                {
                    role: 'user',
                    content: [
                        {
                            type: 'image',
                            source: {
                                type: 'base64',
                                media_type: mimeType,
                                data: base64Data,
                            },
                        },
                        { type: 'text', text: requestBody.prompt },
                    ],
                },
            ],
            max_tokens: 4096,
        };

        console.debug('Multimodal captioning request', body);

        const result = await fetch(url, {
            body: JSON.stringify(body),
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'anthropic-version': '2023-06-01',
                'x-api-key': requestBody.reverse_proxy
                    ? String(requestBody.proxy_password)
                    : readSecret(getUser(c).directories, SECRET_KEYS.CLAUDE),
            },
        });

        if (!result.ok) {
            const text = await result.text();
            console.warn(`Claude API returned error: ${result.status} ${result.statusText}`, text);
            return send(c, { error: true }, result.status);
        }

        const generateResponseJson = (await result.json()) as { content: { text?: string }[] };
        const caption = generateResponseJson.content[0].text;
        console.debug('Claude response:', generateResponseJson);

        if (!caption) {
            return send(c, 'No caption found', 500);
        }

        return sendJson(c, { caption });
    } catch (error) {
        console.error(error);
        return send(c, 'Internal server error', 500);
    }
});
