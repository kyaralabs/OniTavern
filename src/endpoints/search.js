import net from 'node:net';

import fetch from 'node-fetch';

import { decode } from 'html-entities';
import { getUntrustedRequestAgent } from '../private-request-filter.js';
import { createRouter, getBody, send, sendJson, sendStatus } from '../routing.js';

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

/**
 * Extract the transcript of a YouTube video
 * @param {string} videoPageBody HTML of the video page
 * @param {string} lang Language code
 * @returns {Promise<string>} Transcript text
 */
async function extractTranscript(videoPageBody, lang) {
    const RE_XML_TRANSCRIPT = /<text start="([^"]*)" dur="([^"]*)">([^<]*)<\/text>/g;
    const splittedHTML = videoPageBody.split('"captions":');

    if (splittedHTML.length <= 1) {
        if (videoPageBody.includes('class="g-recaptcha"')) {
            throw new Error('Too many requests');
        }
        if (!videoPageBody.includes('"playabilityStatus":')) {
            throw new Error('Video is not available');
        }
        throw new Error('Transcript not available');
    }

    const captions = (() => {
        try {
            return JSON.parse(splittedHTML[1].split(',"videoDetails')[0].replace('\n', ''));
        } catch (e) {
            return undefined;
        }
    })()?.playerCaptionsTracklistRenderer;

    if (!captions) {
        throw new Error('Transcript disabled');
    }

    if (!('captionTracks' in captions)) {
        throw new Error('Transcript not available');
    }

    if (lang && !captions.captionTracks.some((track) => track.languageCode === lang)) {
        throw new Error('Transcript not available in this language');
    }

    const transcriptURL = (
        lang ? captions.captionTracks.find((track) => track.languageCode === lang) : captions.captionTracks[0]
    ).baseUrl;
    const transcriptResponse = await fetch(transcriptURL, {
        headers: {
            ...(lang && { 'Accept-Language': lang }),
            'User-Agent': visitHeaders['User-Agent'],
        },
    });

    if (!transcriptResponse.ok) {
        throw new Error('Transcript request failed');
    }

    const transcriptBody = await transcriptResponse.text();
    const results = [...transcriptBody.matchAll(RE_XML_TRANSCRIPT)];
    const transcript = results.map((result) => ({
        text: result[3],
        duration: parseFloat(result[2]),
        offset: parseFloat(result[1]),
        lang: lang ?? captions.captionTracks[0].languageCode,
    }));
    // The text is double-encoded
    const transcriptText = transcript.map((line) => decode(decode(line.text))).join(' ');
    return transcriptText;
}

/**
 * Get the transcript of a YouTube video
 * @copyright https://github.com/Kakulukian/youtube-transcript (MIT License)
 */
router.post('/transcript', async (c) => {
    try {
        const { id, lang, json } = getBody(c);

        if (!id) {
            console.error('Id is required for /transcript');
            return sendStatus(c, 400);
        }

        const videoPageResponse = await fetch(`https://www.youtube.com/watch?v=${id}`, {
            headers: {
                ...(lang && { 'Accept-Language': lang }),
                'User-Agent': visitHeaders['User-Agent'],
            },
        });

        const videoPageBody = await videoPageResponse.text();

        try {
            const transcriptText = await extractTranscript(videoPageBody, lang);
            return json ? sendJson(c, { transcript: transcriptText, html: videoPageBody }) : send(c, transcriptText);
        } catch (error) {
            if (json) {
                return sendJson(c, { html: videoPageBody, transcript: '' });
            }
            throw error;
        }
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});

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
