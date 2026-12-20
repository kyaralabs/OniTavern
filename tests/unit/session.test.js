import { expect, test } from 'vitest';

import { createRouter } from '../../src/routing.ts';
import { sessionMiddleware } from '../../src/session.ts';
import { listen } from '../util/listen.js';

// Captured from cookie-session 2.1.1 with the test key below, both before and after extending the session.
const signedIn =
    'eyJjc3JmVG9rZW4iOiJhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhIiwiaGFuZGxlIjoiYW5uIiwidmVyc2lvbiI6Im9sZCJ9';
const extended =
    'eyJjc3JmVG9rZW4iOiJhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhIiwiaGFuZGxlIjoiYW5uIiwidmVyc2lvbiI6Im9sZCIsInRvdWNoIjoxNzgwMDAwMDAwMDAwfQ==';

test('a session from cookie-session stays signed in and can be extended or cleared', async () => {
    const router = createRouter();
    router.use(sessionMiddleware({ name: 'session-test', secret: 'local-session-test-key' }));
    router.get('/', (c) => c.json(c.env.incoming.session));
    router.post('/extend', (c) => {
        if (c.env.incoming.session) c.env.incoming.session.touch = 1780000000000;
        return c.body(null, 204);
    });
    router.post('/logout', (c) => {
        c.env.incoming.session = null;
        return c.body(null, 204);
    });

    const { url, close } = await listen(router);
    const headers = { cookie: 'session-test=' + signedIn + '; session-test.sig=-CZeZfLP8MBx4bCA3ctSScZz34A' };
    try {
        const read = await fetch(url, { headers });
        expect(await read.json()).toEqual({ csrfToken: 'a'.repeat(64), handle: 'ann', version: 'old' });
        expect(read.headers.getSetCookie()).toEqual([]);

        const touch = await fetch(url + '/extend', { headers, method: 'POST' });
        expect(touch.headers.getSetCookie()).toEqual([
            'session-test=' + extended + '; path=/; samesite=lax; httponly',
            'session-test.sig=pEvTJA5i2dpaj508B07Tqp8kkX0; path=/; samesite=lax; httponly',
        ]);

        const logout = await fetch(url + '/logout', { headers, method: 'POST' });
        expect(logout.headers.getSetCookie()).toEqual([
            'session-test=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT; samesite=lax; httponly',
            'session-test.sig=ovX9vHk5spxK1PQ2kDlZl0jj_VM; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT; samesite=lax; httponly',
        ]);
    } finally {
        await close();
    }
});
