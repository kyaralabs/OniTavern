import { expect, test } from 'vitest';

import { describeExchange, settleCookieLifetimes } from '../contract/util/describe.js';

test('a cached Date header can cross a second boundary without changing the cookie lifetime', async () => {
    const now = Date.UTC(2026, 0, 1);
    const side = { dataRoot: '', serverDirectory: '', port: 0, since: now };
    const date = (/** @type {number} */ seconds) => new Date(now + seconds * 1000).toUTCString();
    const answer = (/** @type {number} */ sent, /** @type {number} */ expires) =>
        describeExchange(
            {
                headersReceivedAt: now + 10,
                headers: [
                    ['Date', date(sent)],
                    ['Set-Cookie', `session-test=e30=; expires=${date(expires)}; httponly`],
                ],
                body: Buffer.alloc(0),
            },
            side,
        );

    // One server set a 60-second cookie just before the tick. The other still has the previous Date.
    const reference = await answer(0, 59);
    const candidate = await answer(-1, 60);
    settleCookieLifetimes(reference, candidate);
    expect(candidate).toEqual(reference);

    const longer = await answer(0, 61);
    settleCookieLifetimes(reference, longer);
    expect(longer).not.toEqual(reference);
});
