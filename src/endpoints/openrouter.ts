import fetch from 'node-fetch';
import mime from 'mime-types';
import { type Context, createRouter, getUser, sendJson, sendStatus } from '../routing.ts';
import { getBody } from '../request-body.ts';
import { readSecret, SECRET_KEYS } from './secrets.ts';
import { OPENROUTER_HEADERS } from '../constants.ts';

export const router = createRouter();
const API_OPENROUTER = 'https://openrouter.ai/api/v1';

router.post('/models/providers', async (c) => {
    try {
        const { model } = getBody<'POST /api/openrouter/models/providers'>(c);
        const response = await fetch(`${API_OPENROUTER}/models/${model}/endpoints`, {
            method: 'GET',
            headers: {
                Accept: 'application/json',
            },
        });

        if (!response.ok) {
            return sendJson(c, []);
        }

        const data = (await response.json()) as { data?: { endpoints?: { provider_name?: string }[] } } | null;
        const endpoints = data?.data?.endpoints || [];
        const providerNames = endpoints.map((e) => e.provider_name);

        return sendJson(c, providerNames);
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});

type OpenRouterModel = {
    id?: string;
    name?: string;
    architecture?: { input_modalities?: string[]; output_modalities?: string[] };
};

/** Fetches models that accept the requested input and produce the requested output. */
async function fetchModelsByModality(input: string, output: string) {
    const response = await fetch(`${API_OPENROUTER}/models?output_modalities=${encodeURIComponent(output)}`, {
        headers: { Accept: 'application/json' },
    });

    if (!response.ok) {
        console.warn('OpenRouter API request failed', response.statusText);
        return [];
    }

    const data = (await response.json()) as { data?: OpenRouterModel[] } | null;

    if (!Array.isArray(data?.data)) {
        console.warn('OpenRouter API response was not an array');
        return [];
    }

    return data.data
        .filter((model) => {
            const inputs = model?.architecture?.input_modalities;
            const outputs = model?.architecture?.output_modalities;
            return (
                Array.isArray(inputs) && inputs.includes(input) && Array.isArray(outputs) && outputs.includes(output)
            );
        })
        .sort((a, b) => (a.id && b.id ? a.id.localeCompare(b.id) : 0));
}

function listModels(input: string, output: string, format: (model: OpenRouterModel) => unknown) {
    return async (c: Context) => {
        try {
            const models = await fetchModelsByModality(input, output);
            return sendJson(c, models.map(format));
        } catch (error) {
            console.error(error);
            return sendStatus(c, 500);
        }
    };
}

router.post(
    '/models/multimodal',
    listModels('image', 'text', (model) => model.id),
);
router.post(
    '/models/embedding',
    listModels('text', 'embeddings', ({ id, name }) => ({ id, name })),
);
router.post(
    '/models/image',
    listModels('text', 'image', ({ id, name }) => ({ value: id, text: name || id })),
);

router.post('/credits', async (c) => {
    try {
        const key = readSecret(getUser(c).directories, SECRET_KEYS.OPENROUTER);

        if (!key) {
            console.warn('OpenRouter API key not found');
            return sendStatus(c, 400);
        }

        const response = await fetch(`${API_OPENROUTER}/credits`, {
            method: 'GET',
            headers: {
                Accept: 'application/json',
                Authorization: `Bearer ${key}`,
            },
        });

        if (!response.ok) {
            console.warn('OpenRouter credits request failed', response.statusText);
            return sendStatus(c, 500);
        }

        const data = (await response.json()) as { data?: { total_credits?: number; total_usage?: number } | null };
        const totalCredits = data.data?.total_credits ?? 0;
        const totalUsage = data.data?.total_usage ?? 0;
        const remaining = totalCredits - totalUsage;

        return sendJson(c, { remaining, total_credits: totalCredits, total_usage: totalUsage });
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});

router.post('/image/generate', async (c) => {
    try {
        const key = readSecret(getUser(c).directories, SECRET_KEYS.OPENROUTER);

        if (!key) {
            console.warn('OpenRouter API key not found');
            return sendJson(c, { error: 'OpenRouter API key not found' }, 400);
        }

        const body = getBody<'POST /api/openrouter/image/generate'>(c);
        console.debug('OpenRouter image generation request', body);

        const { model, prompt } = body;

        if (!model || !prompt) {
            return sendJson(c, { error: 'Model and prompt are required' }, 400);
        }

        const response = await fetch(`${API_OPENROUTER}/chat/completions`, {
            method: 'POST',
            headers: {
                ...OPENROUTER_HEADERS,
                'Content-Type': 'application/json',
                Authorization: `Bearer ${key}`,
            },
            body: JSON.stringify({
                model,
                messages: [
                    {
                        role: 'user',
                        content: prompt,
                    },
                ],
                modalities: ['image'],
                image_config: {
                    aspect_ratio: body.aspect_ratio || '1:1',
                },
            }),
        });

        if (!response.ok) {
            console.warn('OpenRouter image generation failed', await response.text());
            return sendStatus(c, 500);
        }

        const data = (await response.json()) as {
            choices?: { message?: { images?: { image_url?: { url?: string } }[] } }[];
        } | null;

        const imageUrl = data?.choices?.[0]?.message?.images?.[0]?.image_url?.url;

        if (!imageUrl) {
            console.warn('No image URL found in OpenRouter response', data);
            return sendStatus(c, 500);
        }

        const [mimeType, base64Data] = /^data:(.*);base64,(.*)$/.exec(imageUrl)?.slice(1) || [];

        if (!mimeType || !base64Data) {
            console.warn('Invalid image data format', imageUrl);
            return sendStatus(c, 500);
        }

        const result = {
            format: mime.extension(mimeType) || 'png',
            image: base64Data,
        };

        return sendJson(c, result);
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});
