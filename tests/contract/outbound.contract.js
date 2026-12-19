/**
 * What the server asks of a provider, and how it passes the answer on: whole, part by part, refused, cut. The
 * provider is the mock of `util/outbound.js`, so these tests also say what the server does when a visitor leaves
 * before the end.
 */
import { beforeAll, describe, expect, test, vi } from 'vitest';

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

    test('Claude keeps the provider error on a non-streaming rejection', async () => {
        const visitor = await servers.open();
        await visitor.same({ path: '/api/secrets/write', json: { key: 'api_key_claude', value: 'test' } }, 200);
        const error = { error: { message: 'prompt is too long', type: 'invalid_request_error' } };
        servers.pair.answerOutbound((request, response) => {
            response.writeHead(400, { 'content-type': 'application/json' });
            response.end(JSON.stringify(error));
        });
        const { reference, candidate } = await visitor.send({
            ...GENERATE,
            json: { ...GENERATE.json, chat_completion_source: 'claude', model: 'claude-sonnet-5' },
        });
        expect(reference.description.status).toBe(500);
        expect(reference.description.body?.json).toEqual({ error: true });
        expect(candidate.description.status).toBe(500);
        expect(candidate.description.body?.json).toEqual(error);
        expect(await servers.pair.sameOutbound()).toHaveLength(1);
    });

    test('OpenRouter gets the web search plugin in the chat request', async () => {
        const visitor = await servers.open();
        await visitor.same({ path: '/api/secrets/write', json: { key: 'api_key_openrouter', value: 'test' } }, 200);
        servers.pair.answerOutbound((request, response) => {
            response.writeHead(200, { 'content-type': 'application/json' });
            response.end(JSON.stringify({ choices: [] }));
        });
        await visitor.same(
            {
                path: GENERATE.path,
                json: {
                    chat_completion_source: 'openrouter',
                    model: 'openai/gpt-4o',
                    messages: GENERATE.json.messages,
                    enable_web_search: true,
                },
            },
            200,
        );
        expect(await servers.pair.sameOutbound()).toMatchObject([
            {
                url: 'https://openrouter.ai/api/v1/chat/completions',
                body: { plugins: [{ id: 'web' }] },
            },
        ]);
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
        // The provider closes once the visitor has the first part. The server then cuts its answer too.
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
        expect(answer.failed).toBe('ECONNRESET');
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

/** For a request that the mock leaves without an answer. */
const HELD = Symbol('held');

/**
 * @param {Record<string, (mock: import('./util/outbound.js').OutboundMock) => unknown>} table What to answer in
 * JSON, for each method and path. `HELD` leaves the request without an answer, and a path that is not in the table
 * gets a 404.
 * @returns {import('./util/outbound.js').OutboundAnswer}
 */
function answers(table) {
    return (request, response, mock) => {
        const answer = table[`${request.method} ${new URL(request.url).pathname}`]?.(mock);
        if (answer !== HELD) {
            response.writeHead(answer === undefined ? 404 : 200, { 'content-type': 'application/json' });
            response.end(JSON.stringify(answer ?? null));
        }
    };
}

describe('a picture or a video from a machine that makes it', () => {
    const servers = usePair();
    const WEB_UI = {
        path: '/api/sd/generate',
        json: { url: 'http://pictures.example', auth: 'ann:secret', prompt: 'a cat' },
    };
    const COMFY = { path: '/api/sd/comfy/generate', json: { url: 'http://pictures.example', prompt: '{"prompt":{}}' } };
    const RUNPOD = {
        path: '/api/sd/comfyrunpod/generate',
        json: { url: 'http://pictures.example/v2/x', prompt: '{"prompt":{}}' },
    };
    const VIDEO = { path: '/api/sd/zai/generate-video', json: { prompt: 'a cat', model: 'model-1' } };

    /** @type {Map<unknown, AbortController>} What makes the visitor of each server leave */
    const leaving = new Map();
    /** @type {Set<unknown>} The mocks whose server has told the machine to stop */
    const told = new Set();
    /**
     * @param {import('./util/pair.js').RequestSpec} request The request
     * @returns {(side: import('./util/pair.js').Pair['candidate']) => import('./util/pair.js').RequestSpec} The same request, from a
     * visitor who leaves when `leaving` says so
     */
    const leaves = (request) => (side) => {
        leaving.set(side.outbound, new AbortController());
        return { ...request, leave: leaving.get(side.outbound)?.signal };
    };
    /**
     * @param {Set<unknown>} mocks `told`
     * @returns {Promise<void>} Resolves when both mocks are in it
     */
    const both = (mocks) => vi.waitFor(() => expect(mocks.size).toBe(2), { timeout: 5_000 });
    /** What both servers asked, with a request that is repeated while it waits counted once. */
    const asked = async () =>
        (
            await servers.pair.sameOutbound((requests) =>
                requests.filter((request, index) => request.url !== requests[index - 1]?.url),
            )
        ).map((request) => `${request.method} ${new URL(request.url).pathname} ${request.state}`);

    beforeAll(async () => {
        const visitor = await servers.open();
        for (const key of ['api_key_comfy_runpod', 'api_key_zai']) {
            await visitor.same({ path: '/api/secrets/write', json: { key, value: `secret of ${key}` } }, 200);
        }
        await servers.pair.sameData();
    });

    test('the web UI draws a picture: nobody tells it to stop', async () => {
        const visitor = await servers.open();
        servers.pair.answerOutbound(
            answers({ 'GET /sdapi/v1/options': () => ({}), 'POST /sdapi/v1/txt2img': () => ({ images: ['AAAA'] }) }),
        );
        const answer = await visitor.same(WEB_UI, 200);
        expect(answer.json).toEqual({ images: ['AAAA'] });
        // A server that told the web UI to stop after the answer would do it now: the time of one more request
        // lets that arrive.
        await visitor.same({ method: 'POST', path: '/api/ping' }, 204);

        expect(await asked()).toEqual(['GET /sdapi/v1/options answered', 'POST /sdapi/v1/txt2img answered']);
    });

    test('the visitor leaves while the web UI draws: the server tells it to stop', async () => {
        const visitor = await servers.open();
        told.clear();
        servers.pair.answerOutbound(
            answers({
                'GET /sdapi/v1/options': () => ({}),
                'POST /sdapi/v1/txt2img': (mock) => (leaving.get(mock)?.abort(), HELD),
                'POST /sdapi/v1/interrupt': (mock) => (told.add(mock), {}),
            }),
        );
        expect(await visitor.same(leaves(WEB_UI))).toMatchObject({ left: true, status: undefined });
        await both(told);

        expect(await asked()).toEqual([
            'GET /sdapi/v1/options answered',
            'POST /sdapi/v1/txt2img dropped',
            'POST /sdapi/v1/interrupt answered',
        ]);
    });

    test('ComfyUI draws a picture: nobody tells it to stop', async () => {
        const visitor = await servers.open();
        const picture = { filename: 'cat.png', subfolder: '', type: 'output' };
        servers.pair.answerOutbound(
            answers({
                'POST /prompt': () => ({ prompt_id: 'p1' }),
                'GET /history/p1': () => ({
                    p1: { status: { status_str: 'success' }, outputs: { 9: { images: [picture] } } },
                }),
                'GET /view': () => 'the picture',
            }),
        );
        const answer = await visitor.same(COMFY, 200);
        expect(answer.json).toEqual({ format: 'png', data: Buffer.from('"the picture"').toString('base64') });

        expect(await asked()).toEqual(['POST /prompt answered', 'GET /history/p1 answered', 'GET /view answered']);
    });

    test('the visitor leaves while ComfyUI draws: the server tells it to stop', async () => {
        const visitor = await servers.open();
        told.clear();
        servers.pair.answerOutbound(
            answers({
                'POST /prompt': () => ({ prompt_id: 'p1' }),
                // The picture is not there yet. The server stops waiting for it too: with a request that it left
                // open, the comparison below would fail.
                'GET /history/p1': (mock) => (leaving.get(mock)?.abort(), HELD),
                'POST /interrupt': (mock) => (told.add(mock), {}),
            }),
        );
        expect(await visitor.same(leaves(COMFY))).toMatchObject({ left: true, status: undefined });
        await both(told);

        expect(await asked()).toEqual(['POST /prompt answered', 'GET /history/p1 dropped', 'POST /interrupt answered']);
    });

    test('the visitor leaves while ComfyUI draws on RunPod: the server cancels the job', async () => {
        const visitor = await servers.open();
        told.clear();
        servers.pair.answerOutbound(
            answers({
                'POST /v2/x/run': () => ({ id: 'job1' }),
                'GET /v2/x/status/job1': (mock) => (leaving.get(mock)?.abort(), HELD),
                'POST /v2/x/cancel/job1': (mock) => (told.add(mock), {}),
            }),
        );
        expect(await visitor.same(leaves(RUNPOD))).toMatchObject({ left: true, status: undefined });
        await both(told);

        expect(await asked()).toEqual([
            'POST /v2/x/run answered',
            'GET /v2/x/status/job1 dropped',
            'POST /v2/x/cancel/job1 answered',
        ]);
    });

    test('the visitor leaves before the video is accepted: the server stops asking', async () => {
        const visitor = await servers.open();
        servers.pair.answerOutbound(
            answers({ 'POST /api/paas/v4/videos/generations': (mock) => (leaving.get(mock)?.abort(), HELD) }),
        );
        expect(await visitor.same(leaves(VIDEO))).toMatchObject({ left: true, status: undefined });

        expect(await asked()).toEqual(['POST /api/paas/v4/videos/generations dropped']);
    });
});
