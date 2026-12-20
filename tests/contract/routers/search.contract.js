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

describe('visiting web pages', () => {
    const servers = usePair();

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
        const untyped = await visitor.same(
            {
                path: visit,
                json: { url: 'https://pages.test/untyped', html: 0 },
                schemaIssue: 'POST /api/search/visit body.html invalid_type',
            },
            200,
        );
        expect(untyped.text).toBe('no type');
        expect(untyped.headers['content-type']).toEqual(['null']);
        // A page that is not HTML, where HTML is asked for, and a page that is not there.
        await visitor.same(
            {
                path: visit,
                json: { url: 'https://pages.test/picture.png', html: null },
                schemaIssue: 'POST /api/search/visit body.html invalid_type',
            },
            500,
        );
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
        await visitor.same(
            {
                path: '/api/search/visit',
                json: { html: true },
                schemaIssue: 'POST /api/search/visit body.url invalid_type',
            },
            400,
        );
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
        expect(await servers.pair.sameOutbound()).toEqual([]);
    });
});
