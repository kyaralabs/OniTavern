/**
 * What the server asks of a provider, and how it passes the answer on: whole, part by part, refused, cut. The
 * provider is the mock of `util/outbound.js`, so these tests also say what the server does when a visitor leaves
 * before the end.
 */
import { describe, expect, test, vi } from 'vitest';

import { usePair } from './util/pair.js';

/** A chat completion through an address the user gave, which needs no key. */
const GENERATE = {
    path: '/api/backends/chat-completions/generate',
    json: {
        chat_completion_source: 'custom',
        custom_url: 'http://provider.example/v1',
        custom_include_headers: 'user-agent: Scripted client\nx-title: My app',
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
            headers: { 'user-agent': 'Scripted client', 'x-title': 'My app' },
            body: { model: 'model-1', messages: GENERATE.json.messages, stream: false },
            state: 'answered',
        });
    });

    test.for(['status', 'generate'])('Custom %s identifies the client by default', async (route) => {
        const visitor = await servers.open();
        servers.pair.answerOutbound((request, response) => {
            response.writeHead(200, { 'content-type': 'application/json' });
            response.end(JSON.stringify(route === 'status' ? { data: [] } : { choices: [] }));
        });
        await visitor.same(
            {
                path: '/api/backends/chat-completions/' + route,
                json: { ...GENERATE.json, custom_include_headers: '' },
            },
            200,
        );
        const reference = await servers.pair.reference.outbound.takeRequests();
        expect(reference).toHaveLength(1);
        const headers = { ...reference[0].headers, 'user-agent': 'SillyTavern', 'x-title': 'SillyTavern' };
        expect(await servers.pair.candidate.outbound.takeRequests()).toEqual([{ ...reference[0], headers }]);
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

    test.for([
        {
            source: 'claude',
            model: 'claude-sonnet-5',
            answer: { content: [{ type: 'text', text: 'Hello' }] },
            original: { content: [{ type: 'text', text: 'Hello' }] },
            metadata: { model: 'claude-sonnet-5', usage: { input_tokens: 42 } },
        },
        {
            source: 'makersuite',
            model: 'gemini-3.7-flash',
            answer: { candidates: [{ content: { parts: [{ text: 'Hello' }] } }] },
            original: { responseContent: { parts: [{ text: 'Hello' }] } },
            metadata: { modelVersion: 'gemini-3.7-flash', usageMetadata: { promptTokenCount: 42 } },
        },
    ])(
        '$source preserves usage and model alongside the wrapped reply',
        async ({ source, model, answer, original, metadata }) => {
            const visitor = await servers.open();
            await visitor.same({ path: '/api/secrets/write', json: { key: 'api_key_' + source, value: 'test' } }, 200);
            servers.pair.answerOutbound((request, response) => {
                response.writeHead(200, { 'content-type': 'application/json' });
                response.end(JSON.stringify({ ...answer, ...metadata }));
            });
            const { reference, candidate } = await visitor.send({
                ...GENERATE,
                json: { ...GENERATE.json, chat_completion_source: source, model },
            });
            const reply = { choices: [{ message: { content: 'Hello' } }], ...original };
            expect(reference.description.status).toBe(200);
            expect(candidate.description.status).toBe(200);
            expect(reference.description.body?.json).toEqual(reply);
            expect(candidate.description.body?.json).toEqual({ ...reply, ...metadata });
            expect(candidate.description.headers?.['x-prompt-transformed']).toBeUndefined();

            // Continue rewrites the final assistant role without changing the number of turns.
            const messages = [...GENERATE.json.messages, { role: 'assistant', content: 'Once upon' }];
            const continued = await visitor.send({
                ...GENERATE,
                json: { ...GENERATE.json, chat_completion_source: source, model, messages },
            });
            expect(continued.candidate.description.headers?.['x-prompt-transformed']).toEqual(['1']);
            expect(await servers.pair.sameOutbound()).toHaveLength(2);
        },
    );

    const azure = { azure_base_url: 'https://provider.example', azure_deployment_name: 'example' };
    test.for([
        { source: 'openai' },
        { source: 'nanogpt' },
        { source: 'groq' },
        { source: 'fireworks' },
        { source: 'moonshot' },
        { source: 'chutes' },
        { source: 'minimax' },
        { source: 'xai' },
        { source: 'pollinations', options: { seed: 42 } },
        { source: 'aimlapi', options: { model: 'openai/gpt-oss-120b' } },
        { source: 'azure_openai', options: { ...azure, azure_api_version: '2025-04-01-preview' } },
    ])('$source chat streams ask for usage', async ({ source, options }) => {
        const visitor = await servers.open();
        await visitor.same({ path: '/api/secrets/write', json: { key: 'api_key_' + source, value: 'test' } }, 200);
        servers.pair.answerOutbound((request, response) => {
            response.writeHead(200, EVENT_STREAM);
            response.end(PARTS.join(''));
        });
        const answers = await visitor.send({
            ...STREAMED,
            json: { ...STREAMED.json, chat_completion_source: source, model: 'gpt-4o', ...options },
        });
        const original = answers.reference.description;
        expect(original.status).toBe(200);
        // MiniMax has merged turns since before the reference was recorded.
        // #127 marks this ineligible for calibration but still shows usage.
        expect(answers.candidate.description).toEqual(
            source === 'minimax'
                ? { ...original, headers: { ...original.headers, 'x-prompt-transformed': ['1'] } }
                : original,
        );
        const reference = await servers.pair.reference.outbound.takeRequests();
        const candidate = await servers.pair.candidate.outbound.takeRequests();
        expect(reference).toHaveLength(1);
        const body = { ...reference[0].body, stream_options: { include_usage: true } };
        const headers = { ...reference[0].headers, 'content-length': String(Buffer.byteLength(JSON.stringify(body))) };
        expect(candidate).toEqual([{ ...reference[0], headers, body }]);
    });

    test.for([
        { source: 'openai', options: { reverse_proxy: 'https://provider.example' } },
        { source: 'nanogpt', options: { stream: false } },
        { source: 'aimlapi', options: { model: 'other-model' } },
        { source: 'azure_openai', options: { ...azure, azure_api_version: '2024-02-15-preview' } },
        { source: 'pollinations', options: { pollinations_endpoint: 'anonymous', seed: 42 } },
    ])('$source leaves requests without documented stream support unchanged', async ({ source, options }) => {
        const visitor = await servers.open();
        await visitor.same({ path: '/api/secrets/write', json: { key: 'api_key_' + source, value: 'test' } }, 200);
        servers.pair.answerOutbound((request, response) => {
            response.writeHead(200, { 'content-type': 'application/json' });
            response.end(JSON.stringify({ choices: [] }));
        });
        await visitor.same(
            { ...STREAMED, json: { ...STREAMED.json, chat_completion_source: source, ...options } },
            200,
        );
        expect(await servers.pair.sameOutbound()).toHaveLength(1);
    });

    test('OpenRouter requests routing metadata without changing middle-out', async () => {
        const visitor = await servers.open();
        await visitor.same({ path: '/api/secrets/write', json: { key: 'api_key_openrouter', value: 'test' } }, 200);
        servers.pair.answerOutbound((request, response) => {
            response.writeHead(200, EVENT_STREAM);
            response.end(PARTS.join(''));
        });
        await visitor.same(
            {
                ...STREAMED,
                json: {
                    ...STREAMED.json,
                    chat_completion_source: 'openrouter',
                    model: 'openai/gpt-4o',
                    middleout: 'on',
                },
            },
            200,
        );
        const reference = await servers.pair.reference.outbound.takeRequests();
        const candidate = await servers.pair.candidate.outbound.takeRequests();
        expect(reference).toHaveLength(1);
        expect(candidate[0].headers['x-openrouter-metadata']).toBe('enabled');
        expect(candidate[0].body.transforms).toEqual(['middle-out']);
        expect(candidate).toEqual([
            { ...reference[0], headers: { ...reference[0].headers, 'x-openrouter-metadata': 'enabled' } },
        ]);
    });

    test('Perplexity flags the merged prompt but still returns usage', async () => {
        const visitor = await servers.open();
        await visitor.same({ path: '/api/secrets/write', json: { key: 'api_key_perplexity', value: 'test' } }, 200);
        servers.pair.answerOutbound((request, response) => {
            response.writeHead(200, { 'content-type': 'application/json' });
            response.end(JSON.stringify({ choices: [], usage: { prompt_tokens: 32 } }));
        });
        const { reference, candidate } = await visitor.send({
            ...GENERATE,
            json: {
                ...GENERATE.json,
                chat_completion_source: 'perplexity',
                model: 'sonar',
                messages: [...GENERATE.json.messages, ...GENERATE.json.messages],
            },
        });
        reference.description.headers = { ...reference.description.headers, 'x-prompt-transformed': ['1'] };
        visitor.compare({ reference, candidate }, 200);
        expect((await servers.pair.sameOutbound())[0].body.messages).toHaveLength(1);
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

describe('a picture from a machine that makes it', () => {
    const servers = usePair();
    const WEB_UI = {
        path: '/api/sd/generate',
        json: { url: 'http://pictures.example', auth: 'ann:secret', prompt: 'a cat' },
    };
    const COMFY = { path: '/api/sd/comfy/generate', json: { url: 'http://pictures.example', prompt: '{"prompt":{}}' } };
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
});
