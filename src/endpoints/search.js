import net from 'node:net';

import fetch from 'node-fetch';

import { getUntrustedRequestAgent } from '../private-request-filter.js';
import { createRouter, getBody, send, sendStatus } from '../routing.js';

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
    try {
        const body = getBody(c);
        const url = body.url;
        const html = Boolean(body.html ?? true);

        if (!url) {
            console.error('No url provided for /visit');
            return sendStatus(c, 400);
        }

        try {
            const urlObj = new URL(url);

            // Reject relative URLs
            if (urlObj.protocol === null || urlObj.host === null) {
                throw new Error('Invalid URL format');
            }

            // Reject non-HTTP URLs
            if (urlObj.protocol !== 'http:' && urlObj.protocol !== 'https:') {
                throw new Error('Invalid protocol');
            }

            // Reject URLs with a non-standard port
            if (urlObj.port !== '') {
                throw new Error('Invalid port');
            }

            // Reject IP addresses. A bracketed IPv6 literal keeps its brackets in URL.hostname.
            const bareHostname = urlObj.hostname.replace(/^\[|\]$/g, '');
            if (net.isIP(bareHostname) !== 0) {
                throw new Error('Invalid hostname');
            }

            // Reject localhost and .localhost domains to prevent SSRF bypass
            if (urlObj.hostname === 'localhost' || urlObj.hostname.endsWith('.localhost')) {
                throw new Error('Invalid hostname');
            }
        } catch (error) {
            console.error('Invalid url provided for /visit', url);
            return sendStatus(c, 400);
        }

        console.info('Visiting web URL', url);

        // The URL checks above only guard the literal input. The agent enforces the actual network
        // boundary: it blocks connections to private addresses after DNS resolution, on every redirect
        // hop, and pins the connection to the validated IP to prevent DNS rebinding.
        const result = await fetch(url, { headers: visitHeaders, agent: getUntrustedRequestAgent() });

        if (!result.ok) {
            console.error(`Visit failed ${result.status} ${result.statusText}`);
            return sendStatus(c, 500);
        }

        const contentType = String(result.headers.get('content-type'));

        if (html) {
            if (!contentType.includes('text/html')) {
                console.error(`Visit failed, content-type is ${contentType}, expected text/html`);
                return sendStatus(c, 500);
            }

            const text = await result.text();
            return send(c, text);
        }

        const buffer = await result.arrayBuffer();
        return c.body(Buffer.from(buffer), 200, { 'Content-Type': contentType });
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});
