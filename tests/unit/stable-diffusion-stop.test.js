/**
 * Starts the real server and plays an image host on the loopback interface, to check what the server does when the
 * visitor leaves (Stop, or a closed tab) while the host is slow or failing: the server goes on when the host does not
 * answer the request to stop, and it neither starts nor keeps waiting for work that nobody wants any more.
 */
import fs from 'node:fs';
import http from 'node:http';
import { once } from 'node:events';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import { ApiClient, createDataRoot, REPO_ROOT, startServer } from '../util/test-server.js';

const TEMPLATE = path.join(REPO_ROOT, 'tests', 'fixtures', 'golden-data', 'default-user');
const WAIT = { timeout: 5_000 };

describe('a visitor who leaves while a picture is made', () => {
    /** @type {string} */
    let dataRoot;
    /** @type {Awaited<ReturnType<typeof startServer>>} */
    let server;
    /** @type {ApiClient} */
    let api;
    /** @type {http.Server} */
    let host;
    /** @type {string} */
    let hostUrl;
    /** @type {string[]} What the host was asked, as `METHOD /path` */
    let asked;
    /** @type {(request: http.IncomingMessage, response: http.ServerResponse) => void} */
    let answer;
    /** @type {AbortController} */
    let visitor;
    /** @type {number} How much the server had printed when the test began */
    let printed;

    /**
     * @param {http.ServerResponse} response
     * @param {unknown} data
     */
    const json = (response, data) => {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(data));
    };

    /**
     * Asks the server for a picture, as a visitor who leaves when `visitor` is aborted.
     * @param {string} route
     * @returns {Promise<void>} Resolves once the visitor has left
     */
    const visit = async (route) => {
        const error = await fetch(`${server.url}${route}`, {
            method: 'POST',
            headers: { 'X-CSRF-Token': api.token, Cookie: api.cookie, 'Content-Type': 'application/json' },
            body: JSON.stringify({ url: hostUrl, prompt: '{"prompt":{}}' }),
            signal: visitor.signal,
        }).then(
            (response) => new Error(`The server answered ${response.status}.`),
            (error) => error,
        );
        if (error.name !== 'AbortError') {
            throw error;
        }
    };

    /** The server still answers. One more request also gives it the time to act on what came before. */
    const stillAnswers = async () => {
        if (server.hasExited()) {
            throw new Error(`The server stopped.\n${server.readOutput().slice(-2000)}`);
        }
        expect((await api.post('/api/ping')).status).toBe(204);
    };

    const start = async () => {
        server = await startServer({ dataRoot });
        api = await new ApiClient(server.url).init();
        await api.postJson('/api/secrets/write', { key: 'api_key_comfy_runpod', value: 'a key' });
    };

    beforeAll(async () => {
        host = http.createServer((request, response) => {
            request.resume();
            asked.push(`${request.method} ${request.url}`);
            answer(request, response);
        });
        host.listen(0, '127.0.0.1');
        await once(host, 'listening');
        hostUrl = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (host.address()).port}`;
        dataRoot = createDataRoot({ userTemplate: TEMPLATE });
        await start();
    }, 60_000);

    beforeEach(async () => {
        asked = [];
        visitor = new AbortController();
        // A test that failed may have stopped the server: the next ones get one that runs.
        if (server.hasExited()) {
            await start();
        }
        printed = server.readOutput().length;
    }, 60_000);

    afterAll(async () => {
        host?.closeAllConnections();
        host?.close();
        await server?.stop();
        if (dataRoot) {
            fs.rmSync(dataRoot, { recursive: true, force: true });
        }
    });

    test.for(
        /** @type {[string, string, string, object, string, string][]} */ ([
            [
                'the web UI',
                '/api/sd/generate',
                'GET /sdapi/v1/options',
                {},
                'POST /sdapi/v1/txt2img',
                'POST /sdapi/v1/interrupt',
            ],
            [
                'ComfyUI',
                '/api/sd/comfy/generate',
                'POST /prompt',
                { prompt_id: 'p1' },
                'GET /history/p1',
                'POST /interrupt',
            ],
            [
                'ComfyUI on RunPod',
                '/api/sd/comfyrunpod/generate',
                'POST /run',
                { id: 'job-5' },
                'GET /status/job-5',
                'POST /cancel/job-5',
            ],
        ]),
    )('%s drops the request to stop: the server goes on', async ([, route, begin, begun, draw, stop]) => {
        answer = (request, response) => {
            const asking = `${request.method} ${request.url}`;
            if (asking === begin) {
                json(response, begun);
            } else if (asking === draw) {
                // The picture is not there yet, and the visitor leaves.
                visitor.abort();
            } else {
                // The host is gone, or overloaded: the connection closes without an answer.
                request.socket.destroy();
            }
        };
        await visit(route);
        // The server says that the host could not be told; where it stopped, it said "Uncaught exception" instead.
        await vi.waitFor(
            () => expect(server.readOutput().slice(printed)).toMatch(/failed to (interrupt|cancel)/),
            WAIT,
        );
        await stillAnswers();
        expect(asked).toEqual([begin, draw, stop]);
    });

    test('the visitor leaves before RunPod gives the job its id: the server cancels that job, and waits for nothing', async () => {
        /** @type {http.ServerResponse | undefined} */
        let run;
        answer = (request, response) => {
            if (request.url === '/run') {
                run = response;
                visitor.abort();
            } else {
                json(response, {});
            }
        };
        await visit('/api/sd/comfyrunpod/generate');
        await stillAnswers();
        json(/** @type {http.ServerResponse} */ (run), { id: 'job-5' });

        await vi.waitFor(() => expect(asked).toContain('POST /cancel/job-5'), WAIT);
        await stillAnswers();
        expect(asked).toEqual(['POST /run', 'POST /cancel/job-5']);
    });

    test('the visitor leaves while the web UI gives its options: the server asks for no picture, and stops nothing', async () => {
        /** @type {http.ServerResponse | undefined} */
        let options;
        answer = (request, response) => {
            if (request.url === '/sdapi/v1/options') {
                options = response;
                visitor.abort();
            } else {
                json(response, { images: [] });
            }
        };
        await visit('/api/sd/generate');
        await stillAnswers();
        json(/** @type {http.ServerResponse} */ (options), {});
        await once(/** @type {http.ServerResponse} */ (options), 'finish');

        await stillAnswers();
        await stillAnswers();
        expect(asked).toEqual(['GET /sdapi/v1/options']);
    });
});
