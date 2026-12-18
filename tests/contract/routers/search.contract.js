import { describe, expect, test } from 'vitest';

import { provider } from '../util/outbound.js';
import { usePair } from '../util/pair.js';

/**
 * @param {number} status
 * @param {string} body
 * @param {string | null} [type] Its content type, none if null
 * @returns {import('../util/outbound.js').OutboundAnswer} An answer that is not JSON
 */
const page =
    (status, body, type = 'text/html; charset=utf-8') =>
    (request, response) => {
        response.writeHead(status, type === null ? {} : { 'content-type': type });
        response.end(body);
    };

describe('search: the providers of web search, transcripts of videos and pages', () => {
    const servers = usePair({
        config: { requestOverrides: [{ hosts: ['kobold.test:5001'], headers: { 'X-Of-Config': 'from config' } }] },
    });
    /** What both servers asked the provider, as lines. */
    const asked = async () =>
        (await servers.pair.sameOutbound()).map((request) => `${request.method} ${request.url} ${request.state}`);
    /** @type {(visitor: Awaited<ReturnType<typeof servers.open>>) => Promise<void>} */
    const giveKeys = async (visitor) => {
        for (const key of ['api_key_serpapi', 'api_key_tavily', 'api_key_serper', 'api_key_zai', 'api_key_koboldcpp']) {
            await visitor.same({ path: '/api/secrets/write', json: { key, value: `secret of ${key}` } }, 200);
        }
    };
    const QUERY = 'Zoë & ☂?';

    test('without a key or the fields they need, the providers are not asked', async () => {
        const visitor = await servers.open();
        for (const route of ['serpapi', 'tavily', 'serper', 'zai']) {
            await visitor.same({ path: `/api/search/${route}`, json: { query: QUERY } }, 400);
        }
        await visitor.same({ path: '/api/search/transcript', json: { lang: 'en' } }, 400);
        await visitor.same({ path: '/api/search/searxng', json: { query: QUERY } }, 400);
        await visitor.same({ path: '/api/search/searxng', json: { baseUrl: 'https://searx.test' } }, 400);
        await visitor.same({ path: '/api/search/koboldcpp', json: { query: QUERY } }, 400);
        await visitor.same({ path: '/api/search/visit', json: { html: true } }, 400);
        await giveKeys(visitor);
        await visitor.same({ path: '/api/search/zai', json: {} }, 400);
        expect(await asked()).toEqual([]);
    });

    test('SerpApi: what it finds is passed on', async () => {
        const visitor = await servers.open();
        await giveKeys(visitor);
        const serpapi = { path: '/api/search/serpapi', json: { query: QUERY } };
        const found = { organic_results: [{ title: 'Zoë ☂', link: 'https://a.test' }], n: 1.5 };
        servers.pair.answerOutbound(provider({ 'GET /search.json': [200, found] }));
        const answer = await visitor.same(serpapi, 200);
        expect(answer.json).toEqual(found);
        expect(answer.headers['content-type']).toEqual(['application/json; charset=utf-8']);
        servers.pair.answerOutbound(provider({ 'GET /search.json': [200, 'a text'] }));
        expect((await visitor.same(serpapi, 200)).json).toBe('a text');
        expect(await asked()).toEqual(
            Array(2).fill(
                `GET https://serpapi.com/search.json?q=${encodeURIComponent(QUERY)}&api_key=secret%20of%20api_key_serpapi answered`,
            ),
        );

        // The error of the provider is passed on as text; what is not JSON is a failure of the server.
        servers.pair.answerOutbound(page(401, '{"error":"Invalid key"}', 'application/json'));
        const refused = await visitor.same(serpapi, 500);
        expect(refused.json).toEqual({ error: 'Invalid key' });
        expect(refused.headers['content-type']).toEqual(['text/html; charset=utf-8']);
        servers.pair.answerOutbound(page(503, ''));
        expect((await visitor.same(serpapi, 500)).text).toBe('');
        servers.pair.answerOutbound(page(200, '<html>'));
        expect((await visitor.same(serpapi, 500)).text).toBe('Internal Server Error');
    });

    test('Tavily: a search is asked with the settings of the server', async () => {
        const visitor = await servers.open();
        await giveKeys(visitor);
        const tavily = '/api/search/tavily';
        servers.pair.answerOutbound(provider({ 'POST /search': [200, { answer: 'Zoë', results: [] }] }));
        expect((await visitor.same({ path: tavily, json: { query: QUERY, include_images: 'yes' } }, 200)).json).toEqual(
            { answer: 'Zoë', results: [] },
        );
        await visitor.same({ path: tavily, json: {} }, 200);
        const [withImages, empty] = await servers.pair.sameOutbound();
        expect(withImages).toMatchObject({
            method: 'POST',
            url: 'https://api.tavily.com/search',
            headers: { 'content-type': 'application/json' },
            body: {
                query: QUERY,
                api_key: 'secret of api_key_tavily',
                search_depth: 'basic',
                topic: 'general',
                include_answer: true,
                include_raw_content: false,
                include_images: true,
                include_image_descriptions: false,
                include_domains: [],
                max_results: 10,
            },
        });
        expect(empty.body).toMatchObject({ include_images: false });
        expect(empty.body).not.toHaveProperty('query');

        servers.pair.answerOutbound(provider({ 'POST /search': [432, { detail: 'Over the limit.' }] }));
        expect((await visitor.same({ path: tavily, json: { query: QUERY } }, 500)).json).toEqual({
            detail: 'Over the limit.',
        });
        servers.pair.answerOutbound(page(200, 'not JSON'));
        await visitor.same({ path: tavily, json: { query: QUERY } }, 500);
    });

    test('Serper: a search of pages or of pictures', async () => {
        const visitor = await servers.open();
        await giveKeys(visitor);
        const serper = '/api/search/serper';
        servers.pair.answerOutbound(
            provider({ 'POST /search': [200, { organic: [1] }], 'POST /images': [200, { images: [2] }] }),
        );
        expect((await visitor.same({ path: serper, json: { query: QUERY } }, 200)).json).toEqual({ organic: [1] });
        expect((await visitor.same({ path: serper, json: { query: QUERY, images: true } }, 200)).json).toEqual({
            images: [2],
        });
        const requests = await servers.pair.sameOutbound();
        expect(requests.map((request) => request.url)).toEqual([
            'https://google.serper.dev/search',
            'https://google.serper.dev/images',
        ]);
        expect(requests[0]).toMatchObject({
            method: 'POST',
            headers: { 'x-api-key': 'secret of api_key_serper', 'content-type': 'application/json' },
            body: { q: QUERY },
        });

        servers.pair.answerOutbound(provider({ 'POST /search': [403, { message: 'No.' }] }));
        expect((await visitor.same({ path: serper, json: { query: QUERY } }, 500)).json).toEqual({ message: 'No.' });
        servers.pair.answerOutbound(page(200, '<html>'));
        await visitor.same({ path: serper, json: { query: QUERY } }, 500);
    });

    test('Z.AI: a web search', async () => {
        const visitor = await servers.open();
        await giveKeys(visitor);
        const zai = { path: '/api/search/zai', json: { query: QUERY } };
        const route = 'POST /api/paas/v4/web_search';
        servers.pair.answerOutbound(provider({ [route]: [200, { search_result: [{ title: 'Zoë' }] }] }));
        expect((await visitor.same(zai, 200)).json).toEqual({ search_result: [{ title: 'Zoë' }] });
        expect(await servers.pair.sameOutbound()).toMatchObject([
            {
                url: 'https://api.z.ai/api/paas/v4/web_search',
                headers: { authorization: 'Bearer secret of api_key_zai', 'content-type': 'application/json' },
                body: { search_engine: 'search-prime', search_query: QUERY },
            },
        ]);

        servers.pair.answerOutbound(provider({ [route]: [429, { error: 'Slow down.' }] }));
        expect((await visitor.same(zai, 500)).json).toEqual({ error: 'Slow down.' });
        servers.pair.answerOutbound(page(200, '<html>'));
        await visitor.same(zai, 500);
    });

    test('KoboldCpp: a search through a local server, with its key and the headers of the config', async () => {
        const visitor = await servers.open();
        await giveKeys(visitor);
        const kobold = '/api/search/koboldcpp';
        servers.pair.answerOutbound(provider({ 'POST /api/extra/websearch': [200, [{ title: 'Zoë', url: 'u' }]] }));
        const json = { query: QUERY, url: 'http://kobold.test:5001/v1/', api_type: 'koboldcpp' };
        expect((await visitor.same({ path: kobold, json }, 200)).json).toEqual([{ title: 'Zoë', url: 'u' }]);
        await visitor.same({ path: kobold, json: { url: 'http://other.test' } }, 200);
        const [withKey, plain] = await servers.pair.sameOutbound();
        expect(withKey).toMatchObject({
            method: 'POST',
            url: 'http://kobold.test:5001/api/extra/websearch',
            headers: { authorization: 'Bearer secret of api_key_koboldcpp', 'x-of-config': 'from config' },
            body: { q: QUERY },
        });
        expect(plain.url).toBe('http://other.test/api/extra/websearch');
        expect(plain.headers).not.toHaveProperty('authorization');
        expect(plain.headers).not.toHaveProperty('x-of-config');
        expect(plain.body).toEqual({});

        servers.pair.answerOutbound(provider({ 'POST /api/extra/websearch': [500, { error: 'Down.' }] }));
        expect((await visitor.same({ path: kobold, json }, 500)).json).toEqual({ error: 'Down.' });
        servers.pair.answerOutbound(page(200, '<html>'));
        await visitor.same({ path: kobold, json }, 500);
        await asked();
        // An address that is no address fails before anything is asked.
        await visitor.same({ path: kobold, json: { url: 7 } }, 500);
        expect(await asked()).toEqual([]);
    });

    test('SearXNG: the main page, its style, then the search', async () => {
        const visitor = await servers.open();
        const searxng = '/api/search/searxng';
        const results = '<html><div class="result">Zoë ☂</div></html>';
        servers.pair.answerOutbound(
            provider({
                'GET /': page(200, '<link href="/client1a2b.css" rel="stylesheet">'),
                'GET /client1a2b.css': page(200, 'body {}', 'text/css'),
                'GET /search': page(200, results),
            }),
        );
        const json = { baseUrl: 'https://searx.test/', query: QUERY, preferences: 'p=1', categories: 'general' };
        const found = await visitor.same({ path: searxng, json }, 200);
        expect(found.text).toBe(results);
        expect(found.headers['content-type']).toEqual(['text/html; charset=utf-8']);
        const requests = await servers.pair.sameOutbound();
        expect(requests.map((request) => request.url)).toEqual([
            'https://searx.test/',
            'https://searx.test/client1a2b.css',
            `https://searx.test/search?q=${encodeURIComponent(QUERY).replaceAll('%20', '+')}&preferences=p%3D1&categories=general`,
        ]);
        expect(requests[2].headers).toMatchObject({
            accept: 'text/html',
            'sec-fetch-mode': 'navigate',
            'user-agent': expect.stringContaining('Chrome/123.0.0.0'),
        });

        // A main page with no style: the search is asked next, with the query alone.
        servers.pair.answerOutbound(provider({ 'GET /': page(200, '<html>'), 'GET /search': page(200, '') }));
        expect(
            (await visitor.same({ path: searxng, json: { baseUrl: 'https://searx.test', query: 'q' } }, 200)).text,
        ).toBe('');
        expect(await asked()).toEqual([
            'GET https://searx.test/ answered',
            'GET https://searx.test/search?q=q answered',
        ]);

        servers.pair.answerOutbound(provider({ 'GET /': page(502, 'Bad gateway') }));
        await visitor.same({ path: searxng, json }, 500);
        servers.pair.answerOutbound(provider({ 'GET /': page(200, '<html>'), 'GET /search': page(429, 'Slow') }));
        expect((await visitor.same({ path: searxng, json }, 500)).text).toBe('Internal Server Error');
        expect(await asked()).toHaveLength(3);
        await visitor.same({ path: searxng, json: { baseUrl: 'not an address', query: 'q' } }, 500);
    });

    test('a transcript of a video, in the language asked for', async () => {
        const visitor = await servers.open();
        const transcript = '/api/search/transcript';
        const tracks = [
            { baseUrl: 'https://www.youtube.com/api/timedtext?v=abc&lang=en', languageCode: 'en' },
            { baseUrl: 'https://www.youtube.com/api/timedtext?v=abc&lang=fr', languageCode: 'fr' },
        ];
        const captions = { playerCaptionsTracklistRenderer: { captionTracks: tracks } };
        const video = `<html>"captions":${JSON.stringify(captions)},"videoDetails":{"videoId":"abc"}</html>`;
        const xml =
            '<?xml version="1.0"?><transcript><text start="0.5" dur="1.2">Hello &amp;amp; welcome</text>' +
            '<text start="2" dur="1">Zo&amp;#235; &amp;#9730;</text></transcript>';
        servers.pair.answerOutbound(
            provider({ 'GET /watch': page(200, video), 'GET /api/timedtext': page(200, xml, 'text/xml') }),
        );

        const text = await visitor.same({ path: transcript, json: { id: 'abc' } }, 200);
        expect(text.text).toBe('Hello & welcome Zoë ☂');
        expect(text.headers['content-type']).toEqual(['text/html; charset=utf-8']);
        expect(
            (await visitor.same({ path: transcript, json: { id: 'abc', lang: 'fr', json: true } }, 200)).json,
        ).toEqual({ transcript: 'Hello & welcome Zoë ☂', html: video });
        const requests = await servers.pair.sameOutbound();
        expect(requests.map((request) => request.url)).toEqual([
            'https://www.youtube.com/watch?v=abc',
            'https://www.youtube.com/api/timedtext?v=abc&lang=en',
            'https://www.youtube.com/watch?v=abc',
            'https://www.youtube.com/api/timedtext?v=abc&lang=fr',
        ]);
        expect(requests[0].headers).not.toHaveProperty('accept-language');
        expect(requests[3].headers).toMatchObject({
            'accept-language': 'fr',
            'user-agent': expect.stringContaining('Chrome/123.0.0.0'),
        });

        // A language the video has not, and a transcript the provider does not give.
        await visitor.same({ path: transcript, json: { id: 'abc', lang: 'de' } }, 500);
        expect(await asked()).toEqual(['GET https://www.youtube.com/watch?v=abc answered']);
        servers.pair.answerOutbound(
            provider({ 'GET /watch': page(200, video), 'GET /api/timedtext': page(404, 'Gone') }),
        );
        await visitor.same({ path: transcript, json: { id: 'abc' } }, 500);
        expect(await asked()).toHaveLength(2);
    });

    test.for([
        ['a video with no captions', '<html>"playabilityStatus":{}</html>'],
        ['a video that is not there', '<html></html>'],
        ['a page that asks for a captcha', '<div class="g-recaptcha"></div>'],
        ['captions that are not JSON', '"captions":{not JSON},"videoDetails'],
        ['captions with no tracks', '"captions":{"playerCaptionsTracklistRenderer":{}},"videoDetails'],
    ])('a transcript of %s fails, or gives the page as JSON', async ([, video]) => {
        const visitor = await servers.open();
        const transcript = '/api/search/transcript';
        servers.pair.answerOutbound(provider({ 'GET /watch': page(200, video) }));
        await visitor.same({ path: transcript, json: { id: 'abc' } }, 500);
        expect((await visitor.same({ path: transcript, json: { id: 'abc', json: 1 } }, 200)).json).toEqual({
            html: video,
            transcript: '',
        });
        expect(await asked()).toHaveLength(2);
    });

    test('a page is visited, as a page or as it comes', async () => {
        const visitor = await servers.open();
        const visit = '/api/search/visit';
        const article = '<html><p>Zoë ☂</p></html>';
        const picture = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0xfe]);
        servers.pair.answerOutbound(
            provider({
                'GET /article': page(200, article, 'text/html; charset=iso-8859-1'),
                'GET /picture.png': (request, response) => {
                    response.writeHead(200, { 'content-type': 'image/png' });
                    response.end(picture);
                },
                'GET /untyped': page(200, 'no type', null),
            }),
        );

        const visited = await visitor.same({ path: visit, json: { url: 'https://pages.test/article?id=1' } }, 200);
        expect(visited.text).toBe(article);
        expect(visited.headers['content-type']).toEqual(['text/html; charset=utf-8']);
        const raw = await visitor.same(
            { path: visit, json: { url: 'http://pages.test/picture.png', html: false } },
            200,
        );
        expect(raw.raw.body).toEqual(picture);
        expect(raw.headers['content-type']).toEqual(['image/png']);
        const untyped = await visitor.same({ path: visit, json: { url: 'https://pages.test/untyped', html: 0 } }, 200);
        expect(untyped.text).toBe('no type');
        expect(untyped.headers['content-type']).toEqual(['null']);
        // A page that is not HTML, where HTML is asked for, and a page that is not there.
        await visitor.same({ path: visit, json: { url: 'https://pages.test/picture.png', html: null } }, 500);
        await visitor.same({ path: visit, json: { url: 'https://pages.test/gone' } }, 500);
        const requests = await servers.pair.sameOutbound();
        expect(requests.map((request) => `${request.url} ${request.state}`)).toEqual([
            'https://pages.test/article?id=1 answered',
            'http://pages.test/picture.png answered',
            'https://pages.test/untyped answered',
            'https://pages.test/picture.png answered',
            'https://pages.test/gone answered',
        ]);
        expect(requests[0].headers).toMatchObject({ accept: 'text/html', dnt: '1', pragma: 'no-cache' });
    });

    test('an address that is not of a public web page is not visited', async () => {
        const visitor = await servers.open();
        for (const url of [
            'not an address',
            '/relative',
            'ftp://pages.test/file',
            'file:///etc/passwd',
            'https://pages.test:8443/',
            'http://127.0.0.1/',
            'http://[::1]/',
            'http://2130706433/',
            'http://localhost/',
            'http://admin.LOCALHOST/',
        ]) {
            await visitor.same({ path: '/api/search/visit', json: { url } }, 400);
        }
        expect(await asked()).toEqual([]);
    });
});
