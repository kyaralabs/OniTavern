/**
 * What the server asks of a provider, and how it passes the answer on: whole, part by part, refused, cut. The
 * provider is the mock of `util/outbound.js`, so these tests also say what the server does when a visitor leaves
 * before the end.
 */
import { describe, expect, test } from 'vitest';

import { usePair } from './util/pair.js';

/** A chat completion through an address the user gave, which needs no key. */
const GENERATE = {
    path: '/api/backends/chat-completions/generate',
    json: {
        chat_completion_source: 'custom',
        custom_url: 'http://provider.example/v1',
        model: 'model-1',
        messages: [{ role: 'user', content: 'Hello' }],
        temperature: 0.7,
        max_tokens: 100,
        stream: false,
    },
};
const STREAMED = { ...GENERATE, json: { ...GENERATE.json, stream: true } };
/** Two parts of a streamed reply. */
const PARTS = [
    'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"lo"}}]}\n\n',
];
const EVENT_STREAM = { 'content-type': 'text/event-stream', 'x-provider': 'a header of the provider' };

/**
 * @param {Promise<void>} moment When to leave
 * @returns {AbortSignal} A signal that aborts at that moment
 */
function at(moment) {
    const controller = new AbortController();
    void moment.then(() => controller.abort());
    return controller.signal;
}

describe('a chat completion from a provider', () => {
    const servers = usePair();
    /** How each request to the provider ended, once both servers are known to have asked the same. */
    const states = async () => (await servers.pair.sameOutbound()).map((request) => request.state);

    test('the request the provider gets, and its answer passed on', async () => {
        const visitor = await servers.open();
        servers.pair.answerOutbound((request, response) => {
            response.writeHead(200, { 'content-type': 'application/json', 'x-provider': 'a header of the provider' });
            response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Hello' } }] }));
        });
        const answer = await visitor.same(GENERATE, 200);
        expect(answer.json.choices[0].message.content).toBe('Hello');

        const [asked, ...others] = await servers.pair.sameOutbound();
        expect(others).toEqual([]);
        expect(asked).toMatchObject({
            method: 'POST',
            url: 'http://provider.example/v1/chat/completions',
            body: { model: 'model-1', messages: GENERATE.json.messages, stream: false },
            state: 'answered',
        });
    });

    test('a streamed reply comes part by part, as the provider sends it', async () => {
        const visitor = await servers.open();
        servers.pair.answerOutbound(async (request, response, mock) => {
            response.writeHead(200, EVENT_STREAM);
            response.write(PARTS[0]);
            // The second part is sent once the visitor has the first: a server that waits for the whole reply
            // before it passes it on never gets it.
            await mock.released;
            response.end(PARTS[1]);
        });
        const answer = await visitor.same(
            (side) => ({ ...STREAMED, timeoutMs: 5_000, onData: () => side.outbound.release() }),
            200,
        );
        expect(answer.raw.body.toString()).toBe(PARTS.join(''));
    });

    test('a streamed reply with a compressed answer asked for', async () => {
        const visitor = await servers.open();
        servers.pair.answerOutbound(async (request, response, mock) => {
            response.writeHead(200, EVENT_STREAM);
            response.write(PARTS[0]);
            await mock.released;
            response.end(PARTS[1]);
        });
        await visitor.same(
            (side) => ({
                ...STREAMED,
                headers: { 'accept-encoding': 'gzip, deflate, br' },
                timeoutMs: 5_000,
                onData: () => side.outbound.release(),
            }),
            200,
        );
    });

    test.for([
        [401, 'Unauthorized'],
        [429, 'Too Many Requests'],
        [503, 'Come Back Later'],
    ])('the provider refuses with %i', async ([status, statusText]) => {
        const visitor = await servers.open();
        servers.pair.answerOutbound((request, response) => {
            response.writeHead(Number(status), String(statusText), { 'content-type': 'application/json' });
            response.end(JSON.stringify({ error: { message: 'No.', type: 'insufficient_quota' } }));
        });
        const whole = await visitor.same(GENERATE, 200);
        expect(whole.json).toEqual({ error: { message: 'No.' }, quota_error: status === 429 });
        await visitor.same(STREAMED, status === 401 ? 400 : Number(status));
        expect(await states()).toEqual(['answered', 'answered']);
    });

    test('the provider answers with something that is not JSON', async () => {
        const visitor = await servers.open();
        servers.pair.answerOutbound((request, response) => {
            response.writeHead(200, { 'content-type': 'text/html' });
            response.end('<html>Gateway</html>');
        });
        await visitor.same(GENERATE, 502);
        expect(await states()).toEqual(['answered']);
    });

    test('the provider closes the connection without an answer', async () => {
        const visitor = await servers.open();
        servers.pair.answerOutbound((request, response) => void response.destroy());
        await visitor.same(GENERATE, 502);
        await visitor.same(STREAMED, 502);
        expect(await states()).toEqual(['dropped', 'dropped']);
    });

    test('the provider closes the connection in the middle of a streamed reply', async () => {
        const visitor = await servers.open();
        servers.pair.answerOutbound(async (request, response, mock) => {
            response.writeHead(200, EVENT_STREAM);
            response.write(PARTS[0]);
            await mock.released;
            response.destroy();
        });
        // The provider closes once the visitor has the first part. The server then never ends its answer: the
        // visitor waits until they give up.
        /** @type {string[]} */
        const gotTheFirstPart = [];
        const answer = await visitor.same((side) => ({
            ...STREAMED,
            timeoutMs: 1_500,
            onData: () => {
                gotTheFirstPart.push(side.name);
                side.outbound.release();
            },
        }));
        expect(gotTheFirstPart.sort()).toEqual(['candidate', 'reference']);
        expect(answer.failed).toBe('TIMEOUT');
        expect(await states()).toEqual(['dropped']);
    });

    test('the visitor leaves during a streamed reply: the server stops asking the provider', async () => {
        const visitor = await servers.open();
        servers.pair.answerOutbound((request, response) => {
            response.writeHead(200, EVENT_STREAM);
            response.write(PARTS[0]);
        });
        const answer = await visitor.same(() => {
            const leaving = new AbortController();
            return { ...STREAMED, timeoutMs: 5_000, onData: () => leaving.abort(), leave: leaving.signal };
        }, 200);
        expect(answer.left).toBe(true);

        expect(await states()).toEqual(['dropped']);
    });

    test.for(
        /** @type {[string, typeof GENERATE][]} */ ([
            ['a streamed reply', STREAMED],
            ['a whole reply', GENERATE],
        ]),
    )('the visitor leaves before the provider answers %s: the server stops asking', async ([, request]) => {
        const visitor = await servers.open();
        servers.pair.answerOutbound(() => {});
        const answer = await visitor.same((side) => ({ ...request, leave: at(side.outbound.asked()) }));
        expect(answer).toMatchObject({ left: true, status: undefined });

        expect(await states()).toEqual(['dropped']);
    });
});

describe('a provider that is not asked over HTTP/1', () => {
    const servers = usePair();

    test('the Bing translation, over HTTP/2, is refused its connection: nothing leaves the machine', async () => {
        const visitor = await servers.open();
        await visitor.same({ path: '/api/translate/bing', json: { text: 'Hello', lang: 'fr' } }, 500);
        expect(await servers.pair.sameOutbound()).toEqual([]);
        servers.pair.eachSide((side) => {
            expect(side.server.readOutput()).toContain('A server under test may not connect to bing.com:443');
        });
    });
});
