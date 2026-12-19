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

describe('video transcripts and pages', () => {
    const servers = usePair();
    /** What both servers asked the provider, as lines. */
    const asked = async () =>
        (await servers.pair.sameOutbound()).map((request) => `${request.method} ${request.url} ${request.state}`);

    test('missing video ID or page URL', async () => {
        const visitor = await servers.open();
        await visitor.same({ path: '/api/search/transcript', json: { lang: 'en' } }, 400);
        await visitor.same({ path: '/api/search/visit', json: { html: true } }, 400);
        expect(await asked()).toEqual([]);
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
