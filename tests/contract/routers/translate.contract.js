import { describe, expect, test } from 'vitest';

import { provider } from '../util/outbound.js';
import { usePair } from '../util/pair.js';

describe('translate: the providers of translations', () => {
    const servers = usePair();
    /** @typedef {Awaited<ReturnType<typeof servers.open>>} Visitor */
    /** What both servers asked the provider, as lines. */
    const asked = async () =>
        (await servers.pair.sameOutbound()).map((request) => `${request.method} ${request.url} ${request.state}`);
    /** @type {(visitor: Visitor, secrets: Record<string, string>) => Promise<void>} */
    const giveSecrets = async (visitor, secrets) => {
        for (const [key, value] of Object.entries(secrets)) {
            await visitor.same({ path: '/api/secrets/write', json: { key, value } }, 200);
        }
    };
    /** @type {(answer: import('../util/pair.js').Answer) => { type?: string, text: string }} */
    const textOf = (answer) => ({ type: answer.headers['content-type']?.[0], text: answer.text });
    const HTML = 'text/html; charset=utf-8';
    /**
     * The translation the provider gives, and the status the route answers with: the route passes the field to
     * `send`, which takes a number for the status, and sends nothing for a field that is missing.
     * @type {[unknown, number][]}
     */
    const FIELDS = [
        [undefined, 200],
        [7, 500],
        [404, 404],
        [205, 205],
        [304, 304],
        [599, 599],
        [600, 600],
        [999, 999],
        ['Translated ☂', 200],
    ];
    /**
     * Sends a request once for each of `FIELDS`, with the provider giving it in its reply.
     * @param {Visitor} visitor
     * @param {import('../util/pair.js').RequestSpec} request
     * @param {string} route The method and path of the provider
     * @param {(field: unknown) => unknown} reply The reply of the provider that holds the field
     */
    const passesOnFields = async (visitor, request, route, reply) => {
        for (const [field, status] of FIELDS) {
            servers.pair.answerOutbound(provider({ [route]: [200, reply(field)] }));
            const answer = await visitor.same(request, status);
            if (typeof field === 'string') {
                expect(textOf(answer)).toEqual({ type: HTML, text: field });
            }
        }
        expect(await asked()).toHaveLength(FIELDS.length);
    };

    test('without what they need, the routes refuse and ask no provider', async () => {
        const visitor = await servers.open();
        for (const route of ['libre', 'google', 'yandex', 'lingva', 'deepl', 'onering', 'deeplx', 'bing']) {
            await visitor.same({ path: `/api/translate/${route}`, json: {} }, 400);
        }
        // LibreTranslate needs its address, DeepL its key, whatever the request holds.
        await visitor.same({ path: '/api/translate/libre', json: { text: 'Hello', lang: 'fr' } }, 400);
        await visitor.same({ path: '/api/translate/deepl', json: { text: 'Hello', lang: 'fr' } }, 400);
        // A text without a language, and a language without a text.
        for (const route of ['google', 'lingva', 'deeplx', 'bing']) {
            await visitor.same({ path: `/api/translate/${route}`, json: { text: 'Hello' } }, 400);
            await visitor.same({ path: `/api/translate/${route}`, json: { lang: 'fr' } }, 400);
        }
        await visitor.same({ path: '/api/translate/yandex', json: { chunks: ['Hello'] } }, 400);
        await visitor.same({ path: '/api/translate/yandex', json: { lang: 'fr' } }, 400);
        await visitor.same({ path: '/api/translate/onering', json: { text: 'Hello', from_lang: 'en' } }, 400);
        await visitor.same({ path: '/api/translate/onering', json: { text: 'Hello', to_lang: 'fr' } }, 400);
        await visitor.same({ path: '/api/translate/onering', json: { from_lang: 'en', to_lang: 'fr' } }, 400);
        expect(await asked()).toEqual([]);
    });

    test('LibreTranslate: a text is translated at the address of the user', async () => {
        const visitor = await servers.open();
        await giveSecrets(visitor, { libre_url: 'http://libre.test/translate', libre: 'libre key' });
        const libre = '/api/translate/libre';
        servers.pair.answerOutbound(provider({ 'POST /translate': [200, { translatedText: 'Bonjour ☂' }] }));

        const answer = await visitor.same({ path: libre, json: { text: 'Hello ☂', lang: 'zh-CN' } }, 200);
        expect(textOf(answer)).toEqual({ type: HTML, text: 'Bonjour ☂' });
        await visitor.same({ path: libre, json: { text: 'Hello', lang: 'zh-TW' } }, 200);
        await visitor.same({ path: libre, json: { text: 'Hello', lang: 'pt-BR' } }, 200);
        await visitor.same({ path: libre, json: { text: 'Hello', lang: 'pt-PT' } }, 200);
        await visitor.same({ path: libre, json: { text: 'Hello', lang: 'fr' } }, 200);
        const requests = await servers.pair.sameOutbound();
        expect(requests[0]).toMatchObject({
            method: 'POST',
            url: 'http://libre.test/translate',
            headers: { 'content-type': 'application/json' },
            body: { q: 'Hello ☂', source: 'auto', target: 'zh', format: 'text', api_key: 'libre key' },
        });
        expect(requests.map((request) => request.body.target)).toEqual(['zh', 'zt', 'pt', 'pt', 'fr']);

        // What the provider answers without a translation, or with something else than a text.
        for (const value of [{}, { translatedText: '' }, { translatedText: null }, { translatedText: { a: 1 } }]) {
            servers.pair.answerOutbound(provider({ 'POST /translate': [200, value] }));
            await visitor.same({ path: libre, json: { text: 'Hello', lang: 'fr' } }, 200);
        }
        servers.pair.answerOutbound(provider({ 'POST /translate': [403, { error: 'No.' }] }));
        await visitor.same({ path: libre, json: { text: 'Hello', lang: 'fr' } }, 500);
        servers.pair.answerOutbound((request, response) => void response.end('<html>'));
        await visitor.same({ path: libre, json: { text: 'Hello', lang: 'fr' } }, 500);
        servers.pair.answerOutbound((request, response) => void response.destroy());
        await visitor.same({ path: libre, json: { text: 'Hello', lang: 'fr' } }, 500);
        expect(await asked()).toHaveLength(7);

        await passesOnFields(
            visitor,
            { path: libre, json: { text: 'Hello', lang: 'fr' } },
            'POST /translate',
            (translatedText) => ({ translatedText }),
        );
    });

    test('Google: a text is translated', async () => {
        const visitor = await servers.open();
        const google = '/api/translate/google';
        const batch = 'POST /_/TranslateWebserverUi/data/batchexecute';
        /** What Google answers in its batch: its reply about the text, or `null` when it refused it. */
        const answerBatch = (/** @type {string | null} */ inner) => {
            const body = `)]}'\n\n${JSON.stringify([['wrb.fr', 'MkEWBc', inner, null, null, null, 'generic', '0']])}\n`;
            servers.pair.answerOutbound(
                provider({
                    [batch]: (request, response) => {
                        response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
                        response.end(body);
                    },
                }),
            );
        };
        /** A translation in fragments, which the library joins. */
        const answerWith = (/** @type {string} */ translation) =>
            answerBatch(JSON.stringify([null, [[[translation, null, null, null, null, [[translation]]]], 0, 0, 'en']]));
        /** A translation without fragments: the library returns its first value as it is, whatever it is. */
        const answerFirst = (/** @type {unknown} */ value) =>
            answerBatch(JSON.stringify([null, [[value === undefined ? [] : [value]], 0, 0, 'en']]));
        /** What both servers asked, without the number of the request, which each makes up. */
        const askedWithoutId = () =>
            servers.pair.sameOutbound((requests) =>
                requests.map((request) => ({ ...request, url: request.url.replace(/_reqid=\d+/, '_reqid=<id>') })),
            );

        answerWith('Olá ☂');
        const answer = await visitor.same({ path: google, json: { text: 'Hello ☂', lang: 'pt-BR' } }, 200);
        expect(textOf(answer)).toEqual({ type: 'text/plain; charset=utf-8', text: 'Olá ☂' });
        await visitor.same({ path: google, json: { text: 7, lang: 'fr' } }, 200);
        const requests = await askedWithoutId();
        expect(requests[0]).toMatchObject({
            method: 'POST',
            url: expect.stringMatching(
                /^https:\/\/translate\.google\.com\/_\/TranslateWebserverUi\/data\/batchexecute\?/,
            ),
            headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        });
        expect(decodeURIComponent(requests[0].body)).toContain('[\\"Hello ☂\\",\\"auto\\",\\"pt\\",false]');
        expect(decodeURIComponent(requests[1].body)).toContain('[\\"7\\",\\"auto\\",\\"fr\\",false]');

        // A language Google does not know is refused before it is asked.
        await visitor.same({ path: google, json: { text: 'Hello', lang: 'no such language' } }, 500);
        answerBatch(null);
        await visitor.same({ path: google, json: { text: 'Hello', lang: 'fr' } }, 500);
        servers.pair.answerOutbound(provider({ [batch]: [429, { error: 'Slow down.' }] }));
        await visitor.same({ path: google, json: { text: 'Hello', lang: 'fr' } }, 500);
        servers.pair.answerOutbound((request, response) => void response.end(')]}\'\n\n[["wrb.fr", broken'));
        await visitor.same({ path: google, json: { text: 'Hello', lang: 'fr' } }, 500);
        expect(await askedWithoutId()).toHaveLength(3);

        // The route sends the first value as `send` did after it set the type to text: a number is a status.
        /** @type {[unknown, number][]} */
        const firstValues = [...FIELDS, [null, 200], [{ a: 1 }, 200], [['a', 'b'], 200], [false, 200]];
        for (const [value, status] of firstValues) {
            answerFirst(value);
            const answer = await visitor.same({ path: google, json: { text: 'Hello', lang: 'fr' } }, status);
            if (typeof value === 'string') {
                expect(textOf(answer)).toEqual({ type: 'text/plain; charset=utf-8', text: value });
            }
        }
        expect(await askedWithoutId()).toHaveLength(firstValues.length);
    });

    test('Yandex: the chunks of a text are translated', async () => {
        const visitor = await servers.open();
        const yandex = '/api/translate/yandex';
        const route = 'POST /api/v1/tr.json/translate';
        /** What both servers asked, without the id of the client, which each makes up. */
        const askedWithoutId = () =>
            servers.pair.sameOutbound((requests) =>
                requests.map((request) => ({ ...request, url: request.url.replace(/ucid=[0-9a-f]{32}/, 'ucid=<id>') })),
            );

        servers.pair.answerOutbound(provider({ [route]: [200, { code: 200, text: ['Bon', 'jour ☂'] }] }));
        const answer = await visitor.same({ path: yandex, json: { chunks: ['Hel', 'lo ☂'], lang: 'zh-TW' } }, 200);
        expect(textOf(answer)).toEqual({ type: HTML, text: 'Bon,jour ☂' });
        await visitor.same({ path: yandex, json: { chunks: ['Hello'], lang: 'zh-CN' } }, 200);
        await visitor.same({ path: yandex, json: { chunks: ['Hello'], lang: 'pt-PT' } }, 200);
        await visitor.same({ path: yandex, json: { chunks: 'Hi', lang: 'fr' } }, 200);
        const requests = await askedWithoutId();
        expect(requests[0]).toMatchObject({
            method: 'POST',
            url: 'https://translate.yandex.net/api/v1/tr.json/translate?ucid=<id>&srv=android&format=text',
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: 'text=Hel&text=lo+%E2%98%82&lang=zh',
        });
        expect(requests.map((request) => request.body)).toEqual([
            'text=Hel&text=lo+%E2%98%82&lang=zh',
            'text=Hello&lang=zh',
            'text=Hello&lang=pt',
            'text=H&text=i&lang=fr',
        ]);

        // Chunks that are not a list are refused before Yandex is asked.
        await visitor.same({ path: yandex, json: { chunks: 7, lang: 'fr' } }, 500);
        servers.pair.answerOutbound(provider({ [route]: [200, { code: 200 }] }));
        await visitor.same({ path: yandex, json: { chunks: ['Hello'], lang: 'fr' } }, 500);
        servers.pair.answerOutbound(provider({ [route]: [403, { code: 403, message: 'No.' }] }));
        await visitor.same({ path: yandex, json: { chunks: ['Hello'], lang: 'fr' } }, 500);
        servers.pair.answerOutbound((request, response) => void response.end('<html>'));
        await visitor.same({ path: yandex, json: { chunks: ['Hello'], lang: 'fr' } }, 500);
        expect(await askedWithoutId()).toHaveLength(3);
    });

    test('Lingva: a text is translated at the address of the user, or at lingva.ml', async () => {
        const visitor = await servers.open();
        const lingva = '/api/translate/lingva';
        servers.pair.answerOutbound((request, response) => {
            const url = new URL(request.url);
            response.writeHead(200, { 'content-type': 'application/json' });
            response.end(JSON.stringify({ translation: `${url.hostname} ${decodeURIComponent(url.pathname)}` }));
        });

        const answer = await visitor.same({ path: lingva, json: { text: 'Hello ☂ / ?', lang: 'zh-CN' } }, 200);
        expect(textOf(answer)).toEqual({ type: HTML, text: 'lingva.ml /api/v1/auto/zh/Hello ☂ / ?' });
        await visitor.same({ path: lingva, json: { text: 'Hello', lang: 'zh-TW' } }, 200);
        await visitor.same({ path: lingva, json: { text: 'Hello', lang: 'pt-BR' } }, 200);
        await visitor.same({ path: lingva, json: { text: 'Hello', lang: 'pt-PT' } }, 200);
        await giveSecrets(visitor, { lingva_url: 'http://lingva.test/api/v1/' });
        await visitor.same({ path: lingva, json: { text: 'Hello', lang: 'fr' } }, 200);
        expect(await asked()).toEqual([
            'GET https://lingva.ml/api/v1/auto/zh/Hello%20%E2%98%82%20%2F%20%3F answered',
            'GET https://lingva.ml/api/v1/auto/zh/Hello answered',
            'GET https://lingva.ml/api/v1/auto/pt/Hello answered',
            'GET https://lingva.ml/api/v1/auto/pt/Hello answered',
            'GET http://lingva.test/api/v1/auto/fr/Hello answered',
        ]);

        // An error of Lingva fails once its body is read twice.
        servers.pair.answerOutbound(provider({ 'GET /api/v1/auto/fr/Hello': [404, { error: 'No.' }] }));
        await visitor.same({ path: lingva, json: { text: 'Hello', lang: 'fr' } }, 500);
        for (const value of [{}, { translation: null }, { translation: { a: 1 } }, { translation: '' }]) {
            servers.pair.answerOutbound(provider({ 'GET /api/v1/auto/fr/Hello': [200, value] }));
            await visitor.same({ path: lingva, json: { text: 'Hello', lang: 'fr' } }, 200);
        }
        servers.pair.answerOutbound((request, response) => void response.end('<html>'));
        await visitor.same({ path: lingva, json: { text: 'Hello', lang: 'fr' } }, 500);
        servers.pair.answerOutbound((request, response) => void response.destroy());
        await visitor.same({ path: lingva, json: { text: 'Hello', lang: 'fr' } }, 500);
        expect(await asked()).toHaveLength(7);

        const request = { path: lingva, json: { text: 'Hello', lang: 'fr' } };
        await passesOnFields(visitor, request, 'GET /api/v1/auto/fr/Hello', (translation) => ({ translation }));
    });

    test('DeepL: a text is translated at the free or the pro address', async () => {
        const visitor = await servers.open();
        await giveSecrets(visitor, { deepl: 'deepl key' });
        const deepl = '/api/translate/deepl';
        const translated = { translations: [{ detected_source_language: 'EN', text: 'Guten Tag ☂' }] };
        servers.pair.answerOutbound(provider({ 'POST /v2/translate': [200, translated] }));

        const answer = await visitor.same({ path: deepl, json: { text: 'Hello ☂', lang: 'de' } }, 200);
        expect(textOf(answer)).toEqual({ type: HTML, text: 'Guten Tag ☂' });
        await visitor.same({ path: deepl, json: { text: 'Hello', lang: 'zh-CN', endpoint: 'pro' } }, 200);
        await visitor.same({ path: deepl, json: { text: 'Hello', lang: 'zh-TW', endpoint: 'free' } }, 200);
        await visitor.same({ path: deepl, json: { text: 'Hello', lang: 'pt-BR' } }, 200);
        await visitor.same({ path: deepl, json: { text: 'Hello', lang: 'EN-GB' } }, 200);
        const requests = await servers.pair.sameOutbound();
        expect(requests[0]).toMatchObject({
            method: 'POST',
            url: 'https://api-free.deepl.com/v2/translate',
            headers: {
                accept: 'application/json',
                authorization: 'DeepL-Auth-Key deepl key',
                'content-type': 'application/x-www-form-urlencoded',
            },
            body: 'text=Hello+%E2%98%82&target_lang=de&formality=default',
        });
        expect(requests.map((request) => `${request.url} ${request.body}`)).toEqual([
            'https://api-free.deepl.com/v2/translate text=Hello+%E2%98%82&target_lang=de&formality=default',
            'https://api.deepl.com/v2/translate text=Hello&target_lang=ZH',
            'https://api-free.deepl.com/v2/translate text=Hello&target_lang=ZH',
            'https://api-free.deepl.com/v2/translate text=Hello&target_lang=pt-BR&formality=default',
            'https://api-free.deepl.com/v2/translate text=Hello&target_lang=EN-GB',
        ]);

        servers.pair.answerOutbound(provider({ 'POST /v2/translate': [200, { translations: [] }] }));
        await visitor.same({ path: deepl, json: { text: 'Hello', lang: 'de' } }, 500);
        servers.pair.answerOutbound(provider({ 'POST /v2/translate': [456, { message: 'Quota exceeded' }] }));
        await visitor.same({ path: deepl, json: { text: 'Hello', lang: 'de' } }, 500);
        servers.pair.answerOutbound((request, response) => void response.end('<html>'));
        await visitor.same({ path: deepl, json: { text: 'Hello', lang: 'de' } }, 500);
        expect(await asked()).toHaveLength(3);

        await passesOnFields(
            visitor,
            { path: deepl, json: { text: 'Hello', lang: 'de' } },
            'POST /v2/translate',
            (text) => ({ translations: [{ text }] }),
        );
    });

    test('OneRing: a text is translated at the address of the user, or on this machine', async () => {
        const visitor = await servers.open();
        const onering = '/api/translate/onering';
        servers.pair.answerOutbound(provider({ 'GET /translate': [200, { result: 'Bonjour ☂' }] }));

        const json = { text: 'Hello ☂ & more', from_lang: 'en', to_lang: 'fr', lang: 'pt-BR' };
        const answer = await visitor.same({ path: onering, json }, 200);
        expect(textOf(answer)).toEqual({ type: HTML, text: 'Bonjour ☂' });
        await giveSecrets(visitor, { oneringtranslator_url: 'http://onering.test/translate?old=query' });
        await visitor.same({ path: onering, json }, 200);
        expect(await asked()).toEqual([
            'GET http://127.0.0.1:4990/translate?text=Hello+%E2%98%82+%26+more&from_lang=en&to_lang=fr answered',
            'GET http://onering.test/translate?text=Hello+%E2%98%82+%26+more&from_lang=en&to_lang=fr answered',
        ]);

        for (const value of [{}, { result: null }, { result: ['a'] }]) {
            servers.pair.answerOutbound(provider({ 'GET /translate': [200, value] }));
            await visitor.same({ path: onering, json }, 200);
        }
        servers.pair.answerOutbound(provider({ 'GET /translate': [500, { error: 'No.' }] }));
        await visitor.same({ path: onering, json }, 500);
        servers.pair.answerOutbound((request, response) => void response.end('<html>'));
        await visitor.same({ path: onering, json }, 500);
        expect(await asked()).toHaveLength(5);
        await passesOnFields(visitor, { path: onering, json }, 'GET /translate', (result) => ({ result }));

        // An address that is not one is refused before anything is asked.
        await giveSecrets(visitor, { oneringtranslator_url: 'not an address' });
        await visitor.same({ path: onering, json }, 500);
        expect(await asked()).toEqual([]);
    });

    test('DeepLX: a text is translated at the address of the user, or on this machine', async () => {
        const visitor = await servers.open();
        const deeplx = '/api/translate/deeplx';
        servers.pair.answerOutbound(provider({ 'POST /translate': [200, { code: 200, data: 'Bonjour ☂' }] }));

        const answer = await visitor.same({ path: deeplx, json: { text: 'Hello ☂', lang: 'fr' } }, 200);
        expect(textOf(answer)).toEqual({ type: HTML, text: 'Bonjour ☂' });
        await visitor.same({ path: deeplx, json: { text: 'Hello', lang: 'zh-CN' } }, 200);
        await giveSecrets(visitor, { deeplx_url: 'http://deeplx.test/translate' });
        await visitor.same({ path: deeplx, json: { text: 'Hello', lang: 'zh-TW' } }, 200);
        const requests = await servers.pair.sameOutbound();
        expect(requests[0]).toMatchObject({
            method: 'POST',
            url: 'http://127.0.0.1:1188/translate',
            headers: { accept: 'application/json', 'content-type': 'application/json' },
            body: { text: 'Hello ☂', source_lang: 'auto', target_lang: 'fr' },
        });
        expect(requests.map((request) => `${request.url} ${request.body.target_lang}`)).toEqual([
            'http://127.0.0.1:1188/translate fr',
            'http://127.0.0.1:1188/translate ZH',
            'http://deeplx.test/translate ZH',
        ]);

        for (const value of [{ code: 200 }, { data: null }, { data: { a: 1 } }]) {
            servers.pair.answerOutbound(provider({ 'POST /translate': [200, value] }));
            await visitor.same({ path: deeplx, json: { text: 'Hello', lang: 'fr' } }, 200);
        }
        servers.pair.answerOutbound(provider({ 'POST /translate': [401, { message: 'No.' }] }));
        await visitor.same({ path: deeplx, json: { text: 'Hello', lang: 'fr' } }, 500);
        servers.pair.answerOutbound((request, response) => void response.end('<html>'));
        await visitor.same({ path: deeplx, json: { text: 'Hello', lang: 'fr' } }, 500);
        expect(await asked()).toHaveLength(5);

        await passesOnFields(
            visitor,
            { path: deeplx, json: { text: 'Hello', lang: 'fr' } },
            'POST /translate',
            (data) => ({ code: 200, data }),
        );
    });

    test('Bing, over HTTP/2, is refused its connection: the route fails and nothing leaves the machine', async () => {
        const visitor = await servers.open();
        await visitor.same({ path: '/api/translate/bing', json: { text: 'Hello', lang: 'zh-CN' } }, 500);
        expect(await asked()).toEqual([]);
        servers.pair.eachSide((side) => {
            expect(side.server.readOutput()).toContain('A server under test may not connect to bing.com:443');
        });
    });
});

describe('translate: DeepL with a formality in the configuration', () => {
    const servers = usePair({ config: { deepl: { formality: 'prefer_less' } } });

    test('the formality of the configuration is asked for the languages that have one', async () => {
        const visitor = await servers.open();
        await visitor.same({ path: '/api/secrets/write', json: { key: 'deepl', value: 'deepl key' } }, 200);
        servers.pair.answerOutbound(provider({ 'POST /v2/translate': [200, { translations: [{ text: 'Hallo' }] }] }));
        await visitor.same({ path: '/api/translate/deepl', json: { text: 'Hello', lang: 'ja' } }, 200);
        await visitor.same({ path: '/api/translate/deepl', json: { text: 'Hello', lang: 'pt-PT' } }, 200);
        await visitor.same({ path: '/api/translate/deepl', json: { text: 'Hello', lang: 'ko' } }, 200);
        expect((await servers.pair.sameOutbound()).map((request) => request.body)).toEqual([
            'text=Hello&target_lang=ja&formality=prefer_less',
            'text=Hello&target_lang=pt-PT&formality=prefer_less',
            'text=Hello&target_lang=ko',
        ]);
    });
});
