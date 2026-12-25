import http from 'node:http';
import { text } from 'node:stream/consumers';
import { tryParse } from '../../src/util.ts';

export interface ChatBody {
    input?: string[];
    messages?: import('../../src/prompt-converters.ts').Message[];
    model?: string;
    max_tokens?: number;
    stream?: boolean;
}

export type ChatHandler = (
    body: ChatBody | undefined,
    res: http.ServerResponse,
    req: http.IncomingMessage,
) => void | Promise<void>;

/**
 * A mock OpenAI-compatible Chat Completion provider.
 *
 * By default it answers every generation with the content of the last message of the prompt, so its reply depends
 * only on the request. Set `chatHandler` to answer otherwise: a streamed reply, an error, a reply that never ends.
 */
export class MockServer {
    host: string;

    port: number;

    server?: http.Server;
    /**
     * Every request received, in order, with its parsed JSON body.
     */
    requests: { method: string; url: string; body: ChatBody | undefined }[] = [];
    /**
     * Answers the next Chat Completions requests instead of the default echo, when set.
     */
    chatHandler: ChatHandler | null = null;

    /**
     * Creates an instance of MockServer.
     */
    constructor({ host, port }: { host?: string; port?: number } = {}) {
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
     */
    handleChatCompletions(jsonBody: ChatBody | undefined) {
        const messages = jsonBody?.messages;
        const lastMessage = messages?.[messages.length - 1];
        return MockServer.completion(String(lastMessage?.content ?? 'No prompt messages.'), {
            model: jsonBody?.model,
            reasoning: `${jsonBody?.model}\n${messages?.length}\n${jsonBody?.max_tokens}`,
        });
    }

    /**
     * A non-streamed Chat Completions response body.
     */
    static completion(content: string, { model, reasoning }: { model?: string; reasoning?: string } = {}) {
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
     */
    static sendJson(res: http.ServerResponse, status: number, body: unknown) {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
    }

    /**
     * Starts a streamed (server-sent events) Chat Completions response, and returns functions to send the reply
     * piece by piece and to end it. The caller decides when each piece goes out.
     */
    static startStream(res: http.ServerResponse) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });

        const event = (delta: object, finishReason: string | null = null) =>
            res.write(
                `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finishReason }], created: 0 })}\n\n`,
            );
        event({ role: 'assistant', content: '' });
        return {
            send: (text: string) => event({ content: text }),
            end: () => {
                event({}, 'stop');
                res.end('data: [DONE]\n\n');
            },
        };
    }

    /**
     * Starts the mock server.
     */
    async start() {
        return new Promise<void>((resolve, reject) => {
            const server = http.createServer(async (req, res) => {
                try {
                    const jsonBody = tryParse<ChatBody>(await text(req));
                    this.requests.push({ method: String(req.method), url: String(req.url), body: jsonBody });
                    if (req.method === 'GET' && req.url === '/v1/models') {
                        MockServer.sendJson(res, 200, {
                            object: 'list',
                            data: [{ id: 'mock-model', object: 'model' }],
                        });
                    } else if (req.method === 'POST' && req.url === '/v1/embeddings') {
                        // Two orthogonal directions make retrieval deterministic without a model.
                        const data = jsonBody?.input?.map((value, index) => ({
                            index,
                            embedding: /reef/i.test(value) ? [1, 0] : [0, 1],
                        }));
                        MockServer.sendJson(res, 200, { data });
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
     */
    async stop() {
        return new Promise<void>((resolve, reject) => {
            if (!this.server) {
                return reject(new Error('Server is not running.'));
            }
            this.server.closeAllConnections();
            this.server.close((err?: NodeJS.ErrnoException) => {
                if (err && err?.code !== 'ERR_SERVER_NOT_RUNNING') {
                    return reject(err);
                }
                resolve();
            });
        });
    }
}
