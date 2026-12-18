import fetch from 'node-fetch';
import { translate as bingTranslate } from 'bing-translate-api';
import urlJoin from 'url-join';
import { Translator } from 'google-translate-api-x';

import { createRouter, getBody, getUser, send, sendStatus, sendText } from '../routing.js';
import { getConfigValue, uuidv4 } from '../util.js';
import { readSecret, SECRET_KEYS } from './secrets.js';

const DEEPLX_URL_DEFAULT = 'http://127.0.0.1:1188/translate';
const ONERING_URL_DEFAULT = 'http://127.0.0.1:4990/translate';
const LINGVA_DEFAULT = 'https://lingva.ml/api/v1';

export const router = createRouter();

router.post('/libre', async (c) => {
    try {
        const body = getBody(c);
        const key = readSecret(getUser(c).directories, SECRET_KEYS.LIBRE);
        const url = readSecret(getUser(c).directories, SECRET_KEYS.LIBRE_URL);

        if (!url) {
            console.warn('LibreTranslate URL is not configured.');
            return sendStatus(c, 400);
        }

        if (body.lang === 'zh-CN') {
            body.lang = 'zh';
        }

        if (body.lang === 'zh-TW') {
            body.lang = 'zt';
        }

        if (body.lang === 'pt-BR' || body.lang === 'pt-PT') {
            body.lang = 'pt';
        }

        const text = body.text;
        const lang = body.lang;

        if (!text || !lang) {
            return sendStatus(c, 400);
        }

        console.debug('Input text: ' + text);

        const result = await fetch(url, {
            method: 'POST',
            body: JSON.stringify({
                q: text,
                source: 'auto',
                target: lang,
                format: 'text',
                api_key: key,
            }),
            headers: { 'Content-Type': 'application/json' },
        });

        if (!result.ok) {
            const error = await result.text();
            console.warn('LibreTranslate error: ', result.statusText, error);
            return sendStatus(c, 500);
        }

        /** @type {any} */
        const json = await result.json();
        console.debug('Translated text: ' + json.translatedText);

        return send(c, json.translatedText);
    } catch (error) {
        console.error('Translation error: ' + error.message);
        return sendStatus(c, 500);
    }
});

router.post('/google', async (c) => {
    try {
        const body = getBody(c);
        if (body.lang === 'pt-BR') {
            body.lang = 'pt';
        }

        const text = String(body.text ?? '');
        const lang = String(body.lang ?? '');

        if (!text || !lang) {
            return sendStatus(c, 400);
        }

        console.debug('Input text: ' + text);

        const translator = new Translator({ to: lang, requestFunction: fetch });
        const translatedText = await translator.translate(text).then((result) => result.text);

        console.debug('Translated text: ' + translatedText);
        return sendText(c, translatedText);
    } catch (error) {
        console.error('Translation error', error);
        return sendStatus(c, 500);
    }
});

router.post('/yandex', async (c) => {
    try {
        const body = getBody(c);
        if (body.lang === 'pt-PT') {
            body.lang = 'pt';
        }

        if (body.lang === 'zh-CN' || body.lang === 'zh-TW') {
            body.lang = 'zh';
        }

        const chunks = body.chunks;
        const lang = body.lang;

        if (!chunks || !lang) {
            return sendStatus(c, 400);
        }

        // reconstruct original text to log
        let inputText = '';

        const params = new URLSearchParams();
        for (const chunk of chunks) {
            params.append('text', chunk);
            inputText += chunk;
        }
        params.append('lang', lang);
        const ucid = uuidv4().replaceAll('-', '');

        console.debug('Input text: ' + inputText);

        const result = await fetch(
            `https://translate.yandex.net/api/v1/tr.json/translate?ucid=${ucid}&srv=android&format=text`,
            {
                method: 'POST',
                body: params,
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded',
                },
            },
        );

        if (!result.ok) {
            const error = await result.text();
            console.warn('Yandex error: ', result.statusText, error);
            return sendStatus(c, 500);
        }

        /** @type {any} */
        const json = await result.json();
        const translated = json.text.join();
        console.debug('Translated text: ' + translated);

        return send(c, translated);
    } catch (error) {
        console.error('Translation error: ' + error.message);
        return sendStatus(c, 500);
    }
});

router.post('/lingva', async (c) => {
    try {
        const body = getBody(c);
        const secretUrl = readSecret(getUser(c).directories, SECRET_KEYS.LINGVA_URL);
        const baseUrl = secretUrl || LINGVA_DEFAULT;

        if (!secretUrl && baseUrl === LINGVA_DEFAULT) {
            console.warn('Lingva URL is using default value.', LINGVA_DEFAULT);
        }

        if (body.lang === 'zh-CN' || body.lang === 'zh-TW') {
            body.lang = 'zh';
        }

        if (body.lang === 'pt-BR' || body.lang === 'pt-PT') {
            body.lang = 'pt';
        }

        const text = body.text;
        const lang = body.lang;

        if (!text || !lang) {
            return sendStatus(c, 400);
        }

        console.debug('Input text: ' + text);

        const url = urlJoin(baseUrl, 'auto', lang, encodeURIComponent(text));
        const result = await fetch(url);

        if (!result.ok) {
            const error = await result.text();
            console.warn('Lingva error: ', result.statusText, error);
        }

        /** @type {any} */
        const data = await result.json();
        console.debug('Translated text: ' + data.translation);
        return send(c, data.translation);
    } catch (error) {
        console.error('Translation error', error);
        return sendStatus(c, 500);
    }
});

router.post('/deepl', async (c) => {
    try {
        const body = getBody(c);
        const key = readSecret(getUser(c).directories, SECRET_KEYS.DEEPL);

        if (!key) {
            console.warn('DeepL key is not configured.');
            return sendStatus(c, 400);
        }

        if (body.lang === 'zh-CN' || body.lang === 'zh-TW') {
            body.lang = 'ZH';
        }

        const text = body.text;
        const lang = body.lang;
        const formality = getConfigValue('deepl.formality', 'default');

        if (!text || !lang) {
            return sendStatus(c, 400);
        }

        console.debug('Input text: ' + text);

        const params = new URLSearchParams();
        params.append('text', text);
        params.append('target_lang', lang);

        if (['de', 'fr', 'it', 'es', 'nl', 'ja', 'ru', 'pt-BR', 'pt-PT'].includes(lang)) {
            params.append('formality', formality);
        }

        const endpoint =
            body.endpoint === 'pro' ? 'https://api.deepl.com/v2/translate' : 'https://api-free.deepl.com/v2/translate';

        const result = await fetch(endpoint, {
            method: 'POST',
            body: params,
            headers: {
                Accept: 'application/json',
                Authorization: `DeepL-Auth-Key ${key}`,
                'Content-Type': 'application/x-www-form-urlencoded',
            },
        });

        if (!result.ok) {
            const error = await result.text();
            console.warn('DeepL error: ', result.statusText, error);
            return sendStatus(c, 500);
        }

        /** @type {any} */
        const json = await result.json();
        console.debug('Translated text: ' + json.translations[0].text);

        return send(c, json.translations[0].text);
    } catch (error) {
        console.error('Translation error: ' + error.message);
        return sendStatus(c, 500);
    }
});

router.post('/onering', async (c) => {
    try {
        const body = getBody(c);
        const secretUrl = readSecret(getUser(c).directories, SECRET_KEYS.ONERING_URL);
        const url = secretUrl || ONERING_URL_DEFAULT;

        if (!url) {
            console.warn('OneRing URL is not configured.');
            return sendStatus(c, 400);
        }

        if (!secretUrl && url === ONERING_URL_DEFAULT) {
            console.info('OneRing URL is using default value.', ONERING_URL_DEFAULT);
        }

        if (body.lang === 'pt-BR' || body.lang === 'pt-PT') {
            body.lang = 'pt';
        }

        const text = body.text;
        const from_lang = body.from_lang;
        const to_lang = body.to_lang;

        if (!text || !from_lang || !to_lang) {
            return sendStatus(c, 400);
        }

        const params = new URLSearchParams();
        params.append('text', text);
        params.append('from_lang', from_lang);
        params.append('to_lang', to_lang);

        console.debug('Input text: ' + text);

        const fetchUrl = new URL(url);
        fetchUrl.search = params.toString();

        const result = await fetch(fetchUrl, {
            method: 'GET',
        });

        if (!result.ok) {
            const error = await result.text();
            console.warn('OneRing error: ', result.statusText, error);
            return sendStatus(c, 500);
        }

        /** @type {any} */
        const data = await result.json();
        console.debug('Translated text: ' + data.result);

        return send(c, data.result);
    } catch (error) {
        console.error('Translation error: ' + error.message);
        return sendStatus(c, 500);
    }
});

router.post('/deeplx', async (c) => {
    try {
        const body = getBody(c);
        const secretUrl = readSecret(getUser(c).directories, SECRET_KEYS.DEEPLX_URL);
        const url = secretUrl || DEEPLX_URL_DEFAULT;

        if (!url) {
            console.warn('DeepLX URL is not configured.');
            return sendStatus(c, 400);
        }

        if (!secretUrl && url === DEEPLX_URL_DEFAULT) {
            console.info('DeepLX URL is using default value.', DEEPLX_URL_DEFAULT);
        }

        const text = body.text;
        let lang = body.lang;
        if (body.lang === 'zh-CN' || body.lang === 'zh-TW') {
            lang = 'ZH';
        }

        if (!text || !lang) {
            return sendStatus(c, 400);
        }

        console.debug('Input text: ' + text);

        const result = await fetch(url, {
            method: 'POST',
            body: JSON.stringify({
                text: text,
                source_lang: 'auto',
                target_lang: lang,
            }),
            headers: {
                Accept: 'application/json',
                'Content-Type': 'application/json',
            },
        });

        if (!result.ok) {
            const error = await result.text();
            console.warn('DeepLX error: ', result.statusText, error);
            return sendStatus(c, 500);
        }

        /** @type {any} */
        const json = await result.json();
        console.debug('Translated text: ' + json.data);

        return send(c, json.data);
    } catch (error) {
        console.error('DeepLX translation error: ' + error.message);
        return sendStatus(c, 500);
    }
});

router.post('/bing', async (c) => {
    try {
        const body = getBody(c);
        const text = body.text;
        let lang = body.lang;

        if (body.lang === 'zh-CN') {
            lang = 'zh-Hans';
        }

        if (body.lang === 'zh-TW') {
            lang = 'zh-Hant';
        }

        if (body.lang === 'pt-BR') {
            lang = 'pt';
        }

        if (!text || !lang) {
            return sendStatus(c, 400);
        }

        console.debug('Input text: ' + text);

        const result = await bingTranslate(text, null, lang);
        const translatedText = result?.translation;
        console.debug('Translated text: ' + translatedText);
        return send(c, translatedText);
    } catch (error) {
        console.error('Translation error', error);
        return sendStatus(c, 500);
    }
});
