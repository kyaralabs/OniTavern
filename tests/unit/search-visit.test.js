import express from 'express';
import { describe, test, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { router } from '../../src/endpoints/search.js';
import { getUntrustedRequestAgent } from '../../src/private-request-filter.js';
import { mount } from '../../src/routing.js';
import { listen } from '../util/listen.js';

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock('node-fetch', () => ({
    default: fetchMock,
}));

/** @type {string} */
let baseUrl;
/** @type {() => Promise<void>} */
let close;

beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/search', mount(router));
    ({ url: baseUrl, close } = await listen(app));
});

afterAll(() => close());

beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue({
        ok: true,
        headers: { get: () => 'text/html' },
        text: async () => '<html>ok</html>',
    });
});

function visit(url) {
    return fetch(`${baseUrl}/api/search/visit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
    });
}

describe('POST /api/search/visit URL validation', () => {
    const rejectedUrls = [
        ['missing url', undefined],
        ['empty url', ''],
        ['array instead of a string', ['https://example.com/']],
        ['relative url', '/etc/passwd'],
        ['ftp protocol', 'ftp://example.com/'],
        ['file protocol', 'file:///etc/passwd'],
        ['non-standard port', 'http://example.com:8080/'],
        ['literal IPv4 loopback', 'http://127.0.0.1/'],
        ['literal IPv4 private', 'http://10.0.0.1/'],
        ['literal IPv4 metadata service', 'http://169.254.169.254/'],
        ['hex IPv4 form', 'http://0x7f000001/'],
        ['octal IPv4 form', 'http://0177.0.0.1/'],
        ['decimal IPv4 form', 'http://2130706433/'],
        ['bracketed IPv6 loopback', 'http://[::1]/'],
        ['bracketed IPv6 link-local', 'http://[fe80::1]/'],
        ['localhost', 'http://localhost/'],
        ['localhost subdomain', 'http://sub.localhost/'],
        ['https localhost', 'https://localhost/'],
    ];

    for (const [label, url] of rejectedUrls) {
        test(`rejects ${label} with 400 before any request is made`, async () => {
            const response = await visit(url);
            expect(response.status).toBe(400);
            expect(fetchMock).not.toHaveBeenCalled();
        });
    }

    const allowedUrls = [
        ['public http url', 'http://example.com/'],
        ['public https url', 'https://example.com/some/page?query=1'],
    ];

    for (const [label, url] of allowedUrls) {
        test(`passes ${label} to fetch through the untrusted request agent`, async () => {
            const response = await visit(url);
            expect(response.status).toBe(200);
            expect(await response.text()).toBe('<html>ok</html>');
            expect(fetchMock).toHaveBeenCalledTimes(1);
            expect(fetchMock).toHaveBeenCalledWith(
                url,
                expect.objectContaining({
                    agent: getUntrustedRequestAgent(),
                    size: 16 * 1024 * 1024,
                }),
            );
            expect(getUntrustedRequestAgent()).toBeDefined();
        });
    }
});

test('the upstream fetch receives a 30-second timeout and reports expiry as a visit failure', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort());
    try {
        fetchMock.mockImplementationOnce(async (_, { signal }) => {
            signal?.throwIfAborted();
            return new Response('No timeout', { headers: { 'Content-Type': 'text/html' } });
        });
        expect((await visit('https://example.com/')).status).toBe(500);
        expect(timeout).toHaveBeenCalledWith(30_000);
    } finally {
        timeout.mockRestore();
    }
});
