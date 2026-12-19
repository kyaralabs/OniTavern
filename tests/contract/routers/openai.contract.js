import { describe, expect, test } from 'vitest';

import { provider } from '../util/outbound.js';
import { usePair } from '../util/pair.js';

describe('OpenAI-compatible APIs', () => {
    const servers = usePair();

    test.for([
        { api: 'mistral', key: 'api_key_mistralai', url: 'https://api.mistral.ai/v1/chat/completions' },
        { api: 'xai', key: 'api_key_xai', url: 'https://api.x.ai/v1/chat/completions' },
    ])('$api captions use the selected destination and its credentials', async ({ api, key, url }) => {
        const visitor = await servers.open();
        const path = '/api/openai/caption-image';
        const json = { api, model: 'vision', image: 'data:image/png;base64,AA==', prompt: 'Describe this.' };
        const proxy = 'https://proxy.example/v1';
        const { pair } = servers;
        pair.answerOutbound(
            provider({ 'POST /v1/chat/completions': [200, { choices: [{ message: { content: 'A cat' } }] }] }),
        );

        await visitor.same({ path: '/api/secrets/write', json: { key, value: 'provider-key' } }, 200);
        await visitor.same({ path, json }, 200);
        expect(await pair.sameOutbound()).toMatchObject([{ url, headers: { authorization: 'Bearer provider-key' } }]);

        const proxied = { ...json, reverse_proxy: proxy, proxy_password: 'proxy-key' };
        expect((await visitor.same({ path, json: proxied }, 200)).json).toEqual({ caption: 'A cat' });
        // The reference overwrites the proxy URL after selecting its password. Only the destination changes.
        const original = await pair.reference.outbound.takeRequests();
        expect(original).toMatchObject([{ url, headers: { authorization: 'Bearer proxy-key' }, state: 'answered' }]);
        expect(await pair.candidate.outbound.takeRequests()).toEqual([
            { ...original[0], url: proxy + '/chat/completions' },
        ]);
    });
});
