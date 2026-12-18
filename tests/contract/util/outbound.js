import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { isUtf8 } from 'node:buffer';
import { pathToFileURL } from 'node:url';

/**
 * @typedef {object} OutboundRequest A request that a server under test made to another machine
 * @property {string} method Method
 * @property {string} url Address the server meant it for
 * @property {Record<string, string | string[]>} headers Headers, by their name in lower case
 * @property {any} [body] Body, once it has come whole: parsed if it is JSON, as text if it is text, else its length
 * and a hash
 * @property {'open' | 'answered' | 'dropped'} state `answered` once the whole answer is sent, `dropped` if the
 * connection was closed before that, by the server or by the answer of the test, `open` until one of the two
 */

/**
 * @callback OutboundAnswer Answers a request that a server under test made to another machine
 * @param {OutboundRequest} request The request
 * @param {import('node:http').ServerResponse} response Where to write the answer
 * @param {OutboundMock} mock The mock that received it
 * @returns {void | Promise<void>}
 */

/** Headers that say nothing about what the server asked for: they describe the connection to the mock. */
const CONNECTION_HEADERS = ['host', 'connection', 'x-contract-target', 'x-contract-order'];

/**
 * @param {Buffer} body Body of a request
 * @param {string} type Its content type
 * @returns {any} What to compare of it
 */
function describeBody(body, type) {
    // A form has a random boundary between its parts.
    const boundary = /boundary=("?)([^";]+)\1/.exec(type)?.[2];
    if (boundary) {
        body = Buffer.from(body.toString('latin1').replaceAll(boundary, '<boundary>'), 'latin1');
    }
    if (!isUtf8(body)) {
        return { bytes: body.length, sha256: crypto.createHash('sha256').update(body).digest('hex').slice(0, 16) };
    }
    const text = body.toString('utf8');
    try {
        return JSON.parse(text);
    } catch {
        return text;
    }
}

/**
 * Stands in for every machine that a server under test talks to. With `outbound-preload.js` loaded, the server
 * sends it every request it makes, whatever address the request was meant for.
 */
export class OutboundMock {
    /** @type {import('node:http').Server} */
    #server;
    /** @type {OutboundRequest[]} The requests received, in the order in which they came */
    #requests = [];
    /** @type {WeakMap<OutboundRequest, number>} The number the server gave each request when it made it */
    #orders = new WeakMap();
    /** @type {Set<import('node:stream').Duplex>} The connections that the server opened and sent no request on yet */
    #connecting = new Set();
    /** @type {(() => void)[]} Called when a request comes, or when one gets its answer or is dropped */
    #watchers = [];
    /** @type {Promise<void>} */
    released;
    /** @type {() => void} */
    release;
    /** @type {OutboundAnswer | null} What answers the requests. Until a test sets it, every request gets a 404. */
    answer = null;

    /**
     * @returns {Promise<void>}
     */
    async start() {
        this.#hold();
        this.#server = http.createServer((incoming, response) => {
            const headers = { ...incoming.headers };
            const url = String(headers['x-contract-target']);
            const order = Number(headers['x-contract-order']);
            const type = headers['content-type'] ?? '';
            CONNECTION_HEADERS.forEach((name) => delete headers[name]);
            if (headers['content-type']) {
                headers['content-type'] = type.replace(/boundary=("?)[^";]+\1/, 'boundary=<boundary>');
            }
            // Known from its first line, so that a test which ends while the body comes still counts it.
            /** @type {OutboundRequest} */
            const request = { method: String(incoming.method), url, headers, state: 'open' };
            this.#requests.push(request);
            this.#orders.set(request, order);
            this.#connecting.delete(incoming.socket);
            // The answer of the test that was running when the request came, not of the one after it.
            const answer = this.answer;
            response.on('close', () => {
                request.state = response.writableFinished ? 'answered' : 'dropped';
                this.#changed();
            });

            /** @type {Buffer[]} */
            const chunks = [];
            incoming.on('data', (chunk) => chunks.push(chunk));
            incoming.on('end', () => {
                request.body = describeBody(Buffer.concat(chunks), type);
                this.#changed();
                if (answer) {
                    void answer(request, response, this);
                } else {
                    response.writeHead(404, { 'content-type': 'application/json' });
                    response.end(JSON.stringify({ error: { message: 'The mock has no answer for this request.' } }));
                }
            });
        });
        // A request that the server has sent is on a connection before the mock reads it.
        this.#server.on('connection', (socket) => {
            this.#connecting.add(socket);
            socket.on('close', () => {
                this.#connecting.delete(socket);
                this.#changed();
            });
        });
        await new Promise((resolve) => this.#server.listen(0, '127.0.0.1', () => resolve(undefined)));
    }

    #changed() {
        this.#watchers.splice(0).forEach((watcher) => watcher());
    }

    /**
     * @param {() => boolean} isTrue What to wait for
     * @param {number} timeoutMs How long to wait for it
     * @returns {Promise<void>} Resolves when it is true, or when the time is over
     */
    async #until(isTrue, timeoutMs) {
        const end = AbortSignal.timeout(timeoutMs);
        while (!isTrue() && !end.aborted) {
            await new Promise((resolve) => {
                this.#watchers.push(() => resolve(undefined));
                end.addEventListener('abort', resolve, { once: true });
            });
        }
    }

    /**
     * @returns {Promise<void>} Resolves when the server has made a request
     */
    asked() {
        return this.#until(() => this.#requests.some((request) => 'body' in request), 10_000);
    }

    /**
     * Makes `released` a promise that resolves when the test calls `release()`: for an answer that must wait for
     * the test.
     */
    #hold() {
        this.released = new Promise((resolve) => (this.release = resolve));
    }

    /**
     * Gives the requests received, as they are now, in the order in which the server made them, and forgets them.
     * Waits first until none is `open` and none is still on its way: a request that the server leaves open for five
     * seconds is given as `open`. A server that asks two machines at once, and answers when the first has failed,
     * has sent the second request by then, and the mock may not have read it yet.
     * @returns {Promise<OutboundRequest[]>}
     */
    async takeRequests() {
        const haveCome = () =>
            this.#connecting.size === 0 && this.#requests.every((request) => request.state !== 'open');
        await this.#until(haveCome, 5_000);
        /** @type {(request: OutboundRequest) => number} */
        const orderOf = (request) => this.#orders.get(request) ?? 0;
        const requests = structuredClone(this.#requests.splice(0).sort((a, b) => orderOf(a) - orderOf(b)));
        // Whatever still waits for the test would wait for ever.
        this.release();
        this.#hold();
        return requests;
    }

    /** Environment variables that make a server send its outbound requests here. */
    get env() {
        const { port } = /** @type {import('node:net').AddressInfo} */ (this.#server.address());
        const preload = pathToFileURL(path.join(import.meta.dirname, 'outbound-preload.js')).href;
        return { CONTRACT_OUTBOUND_MOCK: `http://127.0.0.1:${port}`, NODE_OPTIONS: `--import=${preload}` };
    }

    /**
     * @returns {Promise<void>}
     */
    async stop() {
        this.#server.closeAllConnections();
        await new Promise((resolve) => this.#server.close(() => resolve(undefined)));
    }
}
