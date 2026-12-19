import fetch from 'node-fetch';

import { setAdditionalHeadersByType } from '../../additional-headers.js';
import { TEXTGEN_TYPES } from '../../constants.js';
import { createRouter, getBody, getUser, send, sendJson, sendStatus } from '../../routing.js';

export const router = createRouter();

router.post('/embed', async (c) => {
    try {
        const { server, items } = getBody(c);

        if (!server) {
            console.warn('KoboldCpp URL is not set');
            return sendStatus(c, 400);
        }

        /** @type {Record<string, string>} */
        const headers = {};
        setAdditionalHeadersByType(headers, TEXTGEN_TYPES.KOBOLDCPP, server, getUser(c).directories);

        const embeddingsUrl = new URL(server);
        embeddingsUrl.pathname = '/api/extra/embeddings';

        const embeddingsResult = await fetch(embeddingsUrl, {
            method: 'POST',
            headers,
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
