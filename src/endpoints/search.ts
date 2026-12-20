import net from 'node:net';
import { Readable } from 'node:stream';

import fetch from 'node-fetch';

import { getUntrustedRequestAgent } from '../private-request-filter.ts';
import { createRouter, send, sendStatus } from '../routing.js';
import { getBody } from '../request-body.ts';

export const router = createRouter();

// Cosplay as Chrome
const visitHeaders = {
    Accept: 'text/html',
    'User-Agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36',
    'Accept-Language': 'en-US,en;q=0.5',
    'Accept-Encoding': 'gzip, deflate, br',
    Connection: 'keep-alive',
    'Cache-Control': 'no-cache',
    Pragma: 'no-cache',
    TE: 'trailers',
    DNT: '1',
    'Sec-Fetch-Dest': 'document',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Site': 'none',
    'Sec-Fetch-User': '?1',
};

router.post('/visit', async (c) => {
    const body = getBody<'POST /api/search/visit'>(c);
    const url = typeof body?.url === 'string' && URL.parse(body.url);
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.port) {
        return sendStatus(c, 400);
    }

    // URL.hostname retains the brackets on IPv6 literals.
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host) || host === 'localhost' || host.endsWith('.localhost')) {
        return sendStatus(c, 400);
    }

    try {
        // The agent checks resolved addresses on every redirect and pins the connection to the validated IP.
        const result = await fetch(url.href, {
            headers: visitHeaders,
            size: 16 * 1024 * 1024,
            agent: getUntrustedRequestAgent(),
            signal: AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(30_000)]),
        });

        const contentType = String(result.headers.get('content-type'));
        const html = body.html ?? true;
        if (!result.ok || (html && !contentType.includes('text/html'))) {
            if (result.body instanceof Readable) result.body.destroy();
            console.error('Visit failed', result.status, contentType);
            return sendStatus(c, 500);
        }

        if (html) {
            return send(c, await result.text());
        }

        const buffer = await result.arrayBuffer();
        return c.body(Buffer.from(buffer), 200, { 'Content-Type': contentType });
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});
