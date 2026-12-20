import fetch from 'node-fetch';

import { setAdditionalHeadersByType } from '../../additional-headers.ts';
import { TEXTGEN_TYPES } from '../../constants.ts';
import { createRouter, getUser, send, sendJson, sendStatus } from '../../routing.js';
import { getBody } from '../../request-body.ts';
import { type IndexedEmbedding, sortEmbeddings } from '../../vectors/embeddings.ts';

type KoboldEmbedding = IndexedEmbedding<unknown[]>;

export const router = createRouter();

router.post('/embed', async (c) => {
    try {
        const { server, items } = getBody<'POST /api/backends/kobold/embed'>(c);

        if (!server) {
            console.warn('KoboldCpp URL is not set');
            return sendStatus(c, 400);
        }

        const headers: Record<string, string> = {};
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

        // KoboldCpp may wrap each embedding in its own array.
        const data = (await embeddingsResult.json()) as {
            model?: string;
            data?: (KoboldEmbedding | KoboldEmbedding[])[];
        } | null;

        if (!Array.isArray(data?.data)) {
            console.warn('KoboldCpp API response was not an array');
            return sendStatus(c, 500);
        }

        const model = data.model || 'unknown';
        const embeddings = sortEmbeddings(data.data.map((item) => (Array.isArray(item) ? item[0] : item)));
        return sendJson(c, { model, embeddings });
    } catch (error) {
        console.error('KoboldCpp embedding failed', error);
        return send(c, 'Internal server error', 500);
    }
});
