import fetch from 'node-fetch';

import { getConfigValue, mergeObjectWithYaml, excludeKeysByYaml, trimV1 } from '../util.ts';
import { type Context, createRouter, getUser, send, sendJson, sendStatus } from '../routing.ts';
import { nanoGptUrl } from './backends/chat-urls.ts';
import { getBody } from '../request-body.ts';
import { setAdditionalHeadersByType } from '../additional-headers.ts';
import { readSecret, SECRET_KEYS } from './secrets.ts';
import {
    AIMLAPI_HEADERS,
    OPENROUTER_HEADERS,
    POLLINATIONS_ENDPOINT,
    SILICONFLOW_ENDPOINT,
    ZAI_ENDPOINT,
} from '../constants.ts';

export const router = createRouter(['/custom']);

function postJson(url: string, key: string, body: object, headers: Record<string, string> = {}) {
    return fetch(url, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${key}`,
            ...headers,
        },
        body: JSON.stringify(body),
    });
}

// These providers use their saved key even when the request includes a reverse proxy.
const captionKeys = new Map([
    ['custom', SECRET_KEYS.CUSTOM],
    ['openrouter', SECRET_KEYS.OPENROUTER],
    ['ooba', SECRET_KEYS.OOBA],
    ['koboldcpp', SECRET_KEYS.KOBOLDCPP],
    ['llamacpp', SECRET_KEYS.LLAMACPP],
    ['vllm', SECRET_KEYS.VLLM],
    ['aimlapi', SECRET_KEYS.AIMLAPI],
    ['groq', SECRET_KEYS.GROQ],
    ['cohere', SECRET_KEYS.COHERE],
    ['nanogpt', SECRET_KEYS.NANOGPT],
    ['chutes', SECRET_KEYS.CHUTES],
    ['electronhub', SECRET_KEYS.ELECTRONHUB],
    ['workers_ai', SECRET_KEYS.WORKERS_AI],
]);

type CaptionPart = {
    type: string;
    text?: string | null;
    image_url?: { url: string };
    video_url?: { url: string };
};
type CaptionMessage = { role: 'system' | 'user'; content: string | CaptionPart[] };

router.post('/caption-image', async (c) => {
    try {
        const input = getBody<'POST /api/openai/caption-image'>(c);
        const { directories } = getUser(c);
        const { api, reverse_proxy } = input;
        const isAnonymous = input.pollinations_endpoint === POLLINATIONS_ENDPOINT.ANONYMOUS;
        let apiUrl = '';
        let key = '';

        const headers: Record<string, string> = {};
        const bodyParams: Record<string, unknown> = {};

        if (api === 'openai' && !reverse_proxy) {
            apiUrl = 'https://api.openai.com/v1/chat/completions';
            key = readSecret(directories, SECRET_KEYS.OPENAI);
        }

        if (api === 'xai' && !reverse_proxy) {
            apiUrl = 'https://api.x.ai/v1/chat/completions';
            key = readSecret(directories, SECRET_KEYS.XAI);
        }

        if (api === 'mistral' && !reverse_proxy) {
            apiUrl = 'https://api.mistral.ai/v1/chat/completions';
            key = readSecret(directories, SECRET_KEYS.MISTRALAI);
        }

        if (reverse_proxy && input.proxy_password) {
            key = input.proxy_password;
        }

        const savedKey = captionKeys.get(api);
        if (savedKey) key = readSecret(directories, savedKey);

        if (api === 'custom') {
            mergeObjectWithYaml(bodyParams, input.custom_include_body ?? '');
            mergeObjectWithYaml(headers, input.custom_include_headers ?? '');
        }

        if (api === 'ooba') {
            bodyParams.temperature = 0.1;
        }

        if (api === 'moonshot' && !reverse_proxy) {
            key = readSecret(directories, SECRET_KEYS.MOONSHOT);
        }

        if (api === 'zai' && !reverse_proxy) {
            key = readSecret(directories, SECRET_KEYS.ZAI);
        }

        if (api === 'zai') {
            bodyParams.max_tokens = 4096; // default is 1024
        }

        if (api === 'pollinations') {
            key = isAnonymous ? 'anonymous' : readSecret(directories, SECRET_KEYS.POLLINATIONS);
            bodyParams.seed = Math.floor(Math.random() * Math.pow(2, 32));
        }

        const noKeyTypes = ['custom', 'ooba', 'koboldcpp', 'vllm', 'llamacpp'];
        if (!key && !reverse_proxy && !noKeyTypes.includes(api)) {
            console.warn('No key found for API', api);
            return sendStatus(c, 400);
        }

        const messages: CaptionMessage[] = [
            {
                role: 'user',
                content: [
                    { type: 'text', text: input.prompt },
                    { type: 'image_url', image_url: { url: input.image } },
                ],
            },
        ];
        const body = { model: input.model, messages, ...bodyParams };

        const captionSystemPrompt = getConfigValue<string | CaptionPart[]>('openai.captionSystemPrompt', '');
        if (captionSystemPrompt) {
            body.messages.unshift({
                role: 'system',
                content: captionSystemPrompt,
            });
        }

        if (api === 'custom') {
            excludeKeysByYaml(body, input.custom_exclude_body ?? '');
        }

        if (api === 'openrouter') {
            apiUrl = 'https://openrouter.ai/api/v1/chat/completions';
            Object.assign(headers, OPENROUTER_HEADERS);
        }

        if (reverse_proxy) {
            apiUrl = `${reverse_proxy}/chat/completions`;
        }

        if (api === 'custom') {
            apiUrl = `${input.server_url}/chat/completions`;
        }

        if (api === 'aimlapi') {
            apiUrl = 'https://api.aimlapi.com/v1/chat/completions';
            Object.assign(headers, AIMLAPI_HEADERS);
        }

        if (api === 'groq') {
            apiUrl = 'https://api.groq.com/openai/v1/chat/completions';
            if (body.messages?.[0]?.role === 'system') {
                body.messages[0].role = 'user';
            }
        }

        if (api === 'cohere') {
            apiUrl = 'https://api.cohere.ai/v2/chat';
        }

        if (api === 'pollinations') {
            apiUrl = isAnonymous
                ? 'https://text.pollinations.ai/v1/chat/completions'
                : 'https://gen.pollinations.ai/v1/chat/completions';
        }

        if (api === 'moonshot' && !reverse_proxy) {
            apiUrl = 'https://api.moonshot.ai/v1/chat/completions';
        }

        if (api === 'nanogpt') {
            apiUrl = nanoGptUrl() + '/chat/completions';
        }

        if (api === 'chutes') {
            apiUrl = 'https://llm.chutes.ai/v1/chat/completions';
        }

        if (api === 'electronhub') {
            apiUrl = 'https://api.electronhub.ai/v1/chat/completions';
        }

        if (api === 'zai' && !reverse_proxy) {
            apiUrl =
                input.zai_endpoint === ZAI_ENDPOINT.CODING
                    ? 'https://api.z.ai/api/coding/paas/v4/chat/completions'
                    : 'https://api.z.ai/api/paas/v4/chat/completions';
        }

        // Z.AI uses the first multipart message, which can be the configured system prompt.
        if (api === 'zai' && /data:video\/\w+;base64,/.test(input.image)) {
            const message = body.messages.find((msg) => Array.isArray(msg.content));
            if (Array.isArray(message?.content)) {
                const imgContent = message.content.find((part) => part.type === 'image_url');
                if (imgContent) {
                    imgContent.type = 'video_url';
                    imgContent.video_url = imgContent.image_url;
                    delete imgContent.image_url;
                }
            }
        }

        if (api === 'workers_ai') {
            const accountId = String(input.workers_ai_account_id || '').trim();
            if (!accountId) {
                return send(c, { error: 'Cloudflare Workers AI Account ID is required' }, 400);
            }
            apiUrl = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/v1/chat/completions`;
        }

        if (['koboldcpp', 'vllm', 'llamacpp', 'ooba'].includes(api)) {
            apiUrl = `${trimV1(input.server_url ?? '')}/v1/chat/completions`;
        }

        setAdditionalHeadersByType(headers, input.api_type ?? '', apiUrl, directories, input.secret_id);
        console.debug('Multimodal captioning request', body);

        const result = await postJson(apiUrl, key, body, headers);

        if (!result.ok) {
            const text = await result.text();
            console.warn('Multimodal captioning request failed', result.statusText, text);
            return send(c, text, 500);
        }

        const data = (await result.json()) as {
            choices?: { message?: { content?: string } }[];
            message?: { content?: { text?: string }[] };
        } | null;
        console.info('Multimodal captioning response', data);
        const caption = data?.choices?.[0]?.message?.content ?? data?.message?.content?.[0]?.text;

        if (!caption) {
            return send(c, 'No caption found', 500);
        }

        return sendJson(c, { caption });
    } catch (error) {
        console.error(error);
        return send(c, 'Internal server error', 500);
    }
});

router.post('/generate-voice', (c) => generateVoice(c, false));
router.post('/custom/generate-voice', (c) => generateVoice(c, true));

async function generateVoice(c: Context, useCustomEndpoint: boolean) {
    try {
        // A custom provider supplies its own endpoint and audio format.
        const { custom, body } = useCustomEndpoint
            ? ({ custom: true, body: getBody<'POST /api/openai/custom/generate-voice'>(c) } as const)
            : ({ custom: false, body: getBody<'POST /api/openai/generate-voice'>(c) } as const);
        const key = readSecret(getUser(c).directories, custom ? SECRET_KEYS.CUSTOM_OPENAI_TTS : SECRET_KEYS.OPENAI);
        if (!custom && !key) {
            console.warn('No OpenAI key found');
            return sendStatus(c, 400);
        }
        if (custom && !body.provider_endpoint) {
            console.warn('No OpenAI-compatible TTS provider endpoint provided');
            return sendStatus(c, 400);
        }
        const url = custom ? body.provider_endpoint : 'https://api.openai.com/v1/audio/speech';
        const requestBody = {
            input: custom ? (body.input ?? '') : body.text,
            response_format: custom ? (body.response_format ?? 'mp3') : 'mp3',
            voice: body.voice ?? 'alloy',
            speed: body.speed ?? 1,
            model: body.model ?? 'tts-1',
            ...(!custom && body.instructions ? { instructions: body.instructions } : {}),
        };
        if (!custom) {
            console.debug('OpenAI TTS request', requestBody);
        }
        const result = await postJson(url, key, requestBody);
        if (!result.ok) {
            const text = await result.text();
            console.warn('OpenAI request failed', result.statusText, text);
            return send(c, text, 500);
        }

        // Wait for the complete recording so a broken stream can still return an error.
        const audio = new Uint8Array(await result.arrayBuffer());
        return c.body(audio, 200, { 'Content-Type': 'audio/mpeg' });
    } catch (error) {
        console.error('OpenAI TTS generation failed', error);
        return send(c, 'Internal server error', 500);
    }
}

router.post('/electronhub/models', async (c) => {
    try {
        const key = readSecret(getUser(c).directories, SECRET_KEYS.ELECTRONHUB);
        if (!key) {
            console.warn('No ElectronHub key found');
            return sendStatus(c, 400);
        }
        const result = await fetch('https://api.electronhub.ai/v1/models', {
            headers: { Authorization: `Bearer ${key}` },
        });
        if (!result.ok) {
            const text = await result.text();
            console.warn('ElectronHub models request failed', result.statusText, text);
            return send(c, text, 500);
        }

        const data = (await result.json()) as { data?: unknown[] } | null;
        return sendJson(c, Array.isArray(data?.data) ? data.data : []);
    } catch (error) {
        console.error('ElectronHub models fetch failed', error);
        return send(c, 'Internal server error', 500);
    }
});

type EmbeddingResponse = {
    items?: unknown[];
    data?: unknown[];
    result?: { name?: string }[];
};

type EmbeddingProvider = {
    name: string;
    secret: string;
    url: string | (() => string);
    headers?: Record<string, string>;
    models: (response: EmbeddingResponse | null) => unknown[] | undefined;
};

async function embeddingModels(c: Context, { name, secret, url, headers, models }: EmbeddingProvider) {
    try {
        const key = readSecret(getUser(c).directories, secret);
        if (!key) {
            console.warn(`No ${name} key found`);
            return sendStatus(c, 400);
        }

        const target = typeof url === 'function' ? url() : url;
        if (!target) {
            return sendStatus(c, 400);
        }
        const result = await fetch(target, {
            headers: { Authorization: `Bearer ${key}`, ...headers },
        });
        if (!result.ok) {
            const text = await result.text();
            console.warn(`${name} embedding models request failed`, result.statusText, text);
            return send(c, text, 500);
        }

        const data = (await result.json()) as EmbeddingResponse | null;
        const list = models(data);
        if (!Array.isArray(list)) {
            console.warn(`${name} embedding models response invalid`, data);
            return sendStatus(c, 500);
        }
        return sendJson(c, list);
    } catch (error) {
        console.error(`${name} embedding models fetch failed`, error);
        return sendStatus(c, 500);
    }
}

router.post('/chutes/models/embedding', (c) =>
    embeddingModels(c, {
        name: 'Chutes',
        secret: SECRET_KEYS.CHUTES,
        url: 'https://api.chutes.ai/chutes/?template=embedding&include_public=true&limit=999',
        models: (data) => data?.items,
    }),
);

router.post('/nanogpt/models/embedding', (c) =>
    embeddingModels(c, {
        name: 'NanoGPT',
        secret: SECRET_KEYS.NANOGPT,
        url: nanoGptUrl() + '/embedding-models',
        headers: { 'Accept-Encoding': 'identity' },
        models: (data) => data?.data,
    }),
);

router.post('/siliconflow/models/embedding', (c) =>
    embeddingModels(c, {
        name: 'SiliconFlow',
        secret: SECRET_KEYS.SILICONFLOW,
        url: () =>
            getBody<'POST /api/openai/siliconflow/models/embedding'>(c).siliconflow_endpoint === SILICONFLOW_ENDPOINT.CN
                ? 'https://api.siliconflow.cn/v1/models?type=text&sub_type=embedding'
                : 'https://api.siliconflow.com/v1/models?type=text&sub_type=embedding',
        models: (data) => data?.data,
    }),
);

router.post('/workers-ai/models/embedding', (c) =>
    embeddingModels(c, {
        name: 'Workers AI',
        secret: SECRET_KEYS.WORKERS_AI,
        url: () => {
            const accountId = String(
                getBody<'POST /api/openai/workers-ai/models/embedding'>(c).workers_ai_account_id || '',
            ).trim();
            if (!accountId) {
                console.warn('No Workers AI account ID found');
                return '';
            }
            return `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/models/search?task=Text+Embeddings&per_page=100`;
        },
        models: (data) =>
            Array.isArray(data?.result) ? data.result.map((model) => ({ ...model, id: model.name })) : undefined,
    }),
);

router.post('/generate-image', async (c) => {
    try {
        const key = readSecret(getUser(c).directories, SECRET_KEYS.OPENAI);

        if (!key) {
            console.warn('No OpenAI key found');
            return sendStatus(c, 400);
        }

        const body = getBody<'POST /api/openai/generate-image'>(c);
        console.debug('OpenAI request', body);
        const result = await postJson('https://api.openai.com/v1/images/generations', key, body);

        if (!result.ok) {
            const text = await result.text();
            console.warn('OpenAI request failed', result.statusText, text);
            return send(c, text, 500);
        }

        const data = await result.json();
        return sendJson(c, data);
    } catch (error) {
        console.error(error);
        return send(c, 'Internal server error', 500);
    }
});
