import { describe, expect, test } from 'vitest';

import { usePair } from '../util/pair.js';

describe('the list of the extensions', () => {
    const discover = '/api/extensions/discover';

    describe('with the extensions on', () => {
        const servers = usePair();

        test('the list, and its headers alone', async () => {
            const visitor = await servers.open();
            const list = await visitor.same({ path: discover }, 200);
            expect(list.json).toContainEqual({ type: 'system', name: 'regex' });
            expect(list.headers['content-type']).toEqual(['application/json; charset=utf-8']);
            // The headers of the list and no body. An accepted difference: its length is not among them.
            const headers = await visitor.same({ method: 'HEAD', path: discover }, 200);
            expect(headers.headers['content-type']).toEqual(list.headers['content-type']);
            expect(headers.headers['content-length']).toBeUndefined();
            expect(headers.raw.body.length).toBe(0);
            await visitor.same({ method: 'HEAD', path: '/API/Extensions/Discover/?x=1' }, 200);
            await visitor.same({ method: 'POST', path: discover, json: {} }, 404);
            await visitor.same({ method: 'HEAD', path: '/api/extensions/no-such-route' }, 404);
            await visitor.same({ method: 'HEAD', path: '/api/moving-ui/save' }, 404);
        });

        // An accepted difference: the answer has no ETag any more, so the whole list comes each time.
        test('the list, asked again by a visitor who has it', async () => {
            const visitor = await servers.open();
            const { reference } = await visitor.send({ path: discover });
            const etag = reference.exchange.headers?.find(([name]) => name.toLowerCase() === 'etag')?.[1] ?? '';
            expect(etag).toMatch(/^W\//);
            for (const method of ['GET', 'HEAD']) {
                const plain = await visitor.same({ method, path: discover }, 200);
                for (const value of [etag, '*']) {
                    const again = await visitor.same({ method, path: discover, headers: { 'if-none-match': value } });
                    expect([again.status, again.headers, again.body]).toEqual([200, plain.headers, plain.body]);
                }
            }
        });
    });

    // The router answers 404 by itself then, before it looks for a route, whatever the method. CORS is off too:
    // with it on, OPTIONS is answered before the router.
    describe('with the extensions off', () => {
        const servers = usePair({ config: { extensions: { enabled: false }, cors: { enabled: false } } });

        test.for([
            ['GET', discover],
            ['HEAD', discover],
            ['POST', discover],
            ['OPTIONS', discover],
            ['TRACE', discover],
            ['GET', '/api/extensions/no-such-route'],
            ['POST', '/api/extensions'],
        ])('%s %s', async ([method, target]) => {
            const visitor = await servers.open();
            const refused = await visitor.same({ method, path: target }, 404);
            expect(refused.headers['content-type']).toEqual(['text/plain; charset=utf-8']);
        });
    });

    describe('with CORS off', () => {
        const servers = usePair({ config: { cors: { enabled: false } } });

        test('OPTIONS names the two methods of the route', async () => {
            const visitor = await servers.open();
            const options = await visitor.same({ method: 'OPTIONS', path: discover }, 200);
            expect(options.headers.allow).toEqual(['GET,HEAD']);
        });
    });
});
