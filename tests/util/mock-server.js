import http from 'node:http';
import { readAllChunks, tryParse } from '../../src/util.ts';

/**
 * @typedef {object} ChatBody
 * @property {import('../../src/prompt-converters.ts').Message[]} [messages]
 * @property {string} [model]
 * @property {number} [max_tokens]
 * @property {boolean} [stream]
 */

/**
 * Answers a Chat Completions request. It writes the whole response itself, with the helpers below.
 * @callback ChatHandler
 * @param {ChatBody | undefined} body Parsed JSON body of the request
 * @param {import('node:http').ServerResponse} res Response to write
 * @param {import('node:http').IncomingMessage} req Request
 * @returns {void|Promise<void>}
 */

/**
 * A mock OpenAI-compatible Chat Completion provider.
 *
 * By default it answers every generation with the content of the last message of the prompt, so its reply depends
 * only on the request. Set `chatHandler` to answer otherwise: a streamed reply, an error, a reply that never ends.
 */
export class MockServer {
    /** @type {string} */
    host;
    /** @type {number} */
    port;
    /** @type {http.Server | undefined} */
    server;
    /**
     * Every request received, in order, with its parsed JSON body.
     * @type {{ method: string, url: string, body: ChatBody | undefined }[]}
     */
    requests = [];
    /**
     * Answers the next Chat Completions requests instead of the default echo, when set.
     * @type {ChatHandler|null}
     */
    chatHandler = null;

    /**
     * Creates an instance of MockServer.
     * @param {object} [param] Options object.
     * @param {string} [param.host] The hostname or IP address to bind the server to.
     * @param {number} [param.port] The port number to listen on. 0 picks a free port, which `port` holds once started.
     */
    constructor({ host, port } = {}) {
        this.host = host ?? '127.0.0.1';
        this.port = port ?? 3000;
    }

    /** Base URL of the OpenAI-compatible API, as the Custom source expects it. */
    get url() {
        return `http://${this.host}:${this.port}/v1`;
    }

    /** The generation requests received so far. */
    get generations() {
        return this.requests.filter((r) => r.method === 'POST' && r.url === '/v1/chat/completions');
    }

    /** Forgets the requests received and goes back to the default answer. */
    reset() {
        this.requests.length = 0;
        this.chatHandler = null;
    }

    /**
     * Handles Chat Completions requests.
     * @param {ChatBody | undefined} jsonBody The parsed JSON body from the request.
     * @returns {object} Mock response object.
     */
    handleChatCompletions(jsonBody) {
        const messages = jsonBody?.messages;
        const lastMessage = messages?.[messages.length - 1];
        return MockServer.completion(String(lastMessage?.content ?? 'No prompt messages.'), {
            model: jsonBody?.model,
            reasoning: `${jsonBody?.model}\n${messages?.length}\n${jsonBody?.max_tokens}`,
        });
    }

    /**
     * A non-streamed Chat Completions response body.
     * @param {string} content Reply
     * @param {object} [options]
     * @param {string} [options.model] Model name
     * @param {string} [options.reasoning] Reasoning content
     * @returns {object}
     */
    static completion(content, { model, reasoning } = {}) {
        return {
            choices: [
                {
                    finish_reason: 'stop',
                    index: 0,
                    message: { role: 'assistant', reasoning_content: reasoning, content },
                },
            ],
            created: 0,
            model,
        };
    }

    /**
     * Writes a JSON response.
     * @param {import('node:http').ServerResponse} res Response
     * @param {number} status HTTP status
     * @param {unknown} body Body
     */
    static sendJson(res, status, body) {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
    }

    /**
     * Starts a streamed (server-sent events) Chat Completions response, and returns functions to send the reply
     * piece by piece and to end it. The caller decides when each piece goes out.
     * @param {import('node:http').ServerResponse} res Response
     * @returns {{ send: (text: string) => void, end: () => void }}
     */
    static startStream(res) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        /**
         * @param {object} delta Delta
         * @param {string|null} [finishReason] Why the reply ended, on the last event
         */
        const event = (delta, finishReason = null) =>
            res.write(
                `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finishReason }], created: 0 })}\n\n`,
            );
        event({ role: 'assistant', content: '' });
        return {
            send: (text) => event({ content: text }),
            end: () => {
                event({}, 'stop');
                res.end('data: [DONE]\n\n');
            },
        };
    }

    /**
     * Starts the mock server.
     * @returns {Promise<void>}
     */
    async start() {
        return new Promise((resolve, reject) => {
            const server = http.createServer(async (req, res) => {
                try {
                    const body = await readAllChunks(req);
                    /** @type {ChatBody | undefined} */
                    const jsonBody = tryParse(body.toString());
                    this.requests.push({ method: String(req.method), url: String(req.url), body: jsonBody });
                    if (req.method === 'GET' && req.url === '/v1/models') {
                        MockServer.sendJson(res, 200, {
                            object: 'list',
                            data: [{ id: 'mock-model', object: 'model' }],
                        });
                    } else if (req.method === 'POST' && req.url === '/v1/chat/completions') {
                        if (this.chatHandler) {
                            await this.chatHandler(jsonBody, res, req);
                        } else {
                            MockServer.sendJson(res, 200, this.handleChatCompletions(jsonBody));
                        }
                    } else {
                        res.writeHead(404);
                        res.end();
                    }
                } catch (error) {
                    if (!res.headersSent) {
                        res.writeHead(500);
                    }
                    res.end();
                }
            });

            this.server = server;
            server.on('error', reject);
            server.listen(this.port, this.host, () => {
                const address = server.address();
                if (address && typeof address === 'object') {
                    this.port = address.port;
                }
                resolve();
            });
        });
    }

    /**
     * Stops the mock server.
     * @returns {Promise<void>}
     */
    async stop() {
        return new Promise((resolve, reject) => {
            if (!this.server) {
                return reject(new Error('Server is not running.'));
            }
            this.server.closeAllConnections();
            this.server.close((/** @type {NodeJS.ErrnoException|undefined} */ err) => {
                if (err && err?.code !== 'ERR_SERVER_NOT_RUNNING') {
                    return reject(err);
                }
                resolve();
            });
        });
    }
}
