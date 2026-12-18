import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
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

/**
 * @param {Record<string, [number, unknown] | OutboundAnswer>} table What the provider
 * answers for each method and path: a status and a value sent as JSON, or a function that answers. A path that is
 * not in the table gets a 404.
 * @returns {OutboundAnswer}
 */
export function provider(table) {
    return (request, response, mock) => {
        const answer = table[`${request.method} ${new URL(request.url).pathname}`] ?? [404, { error: 'No.' }];
        if (typeof answer === 'function') {
            return answer(request, response, mock);
        }
        response.writeHead(answer[0], { 'content-type': 'application/json' });
        response.end(JSON.stringify(answer[1]));
    };
}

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
    /** @type {WeakMap<OutboundRequest, { pid: string, number: number }>} The process that made each, and its number */
    #orders = new WeakMap();
    /** @type {Map<string, Set<number>>} The numbers of the requests that have come from each process of the server */
    #received = new Map();
    /** @type {Map<string, number>} For each process, the number up to which a take has waited for the requests */
    #waitedFor = new Map();
    /** Where the server writes how many requests it has made: its process, then the count */
    #countFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'contract-outbound-')), 'count');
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
            const [pid, number] = String(headers['x-contract-order']).split(' ');
            const type = headers['content-type'] ?? '';
            CONNECTION_HEADERS.forEach((name) => delete headers[name]);
            if (headers['content-type']) {
                headers['content-type'] = type.replace(/boundary=("?)[^";]+\1/, 'boundary=<boundary>');
            }
            // Known from its first line, so that a test which ends while the body comes still counts it.
            /** @type {OutboundRequest} */
            const request = { method: String(incoming.method), url, headers, state: 'open' };
            this.#requests.push(request);
            this.#orders.set(request, { pid, number: Number(number) });
            this.#received.set(pid, (this.#received.get(pid) ?? new Set()).add(Number(number)));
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
     * Waits first until every request that the server has made since the last take has come, and none is `open`: a
     * request that the server leaves open, or that never comes, is waited for five seconds, once. A server that asks
     * two machines at once, and answers when the first has failed, has made the second request by then, and the mock
     * may not have read it yet.
     * @returns {Promise<OutboundRequest[]>}
     */
    async takeRequests() {
        const [pid = '', made = '0'] = fs.existsSync(this.#countFile)
            ? fs.readFileSync(this.#countFile, 'utf8').split(' ')
            : [];
        const since = this.#waitedFor.get(pid) ?? 0;
        const haveCome = () => {
            const received = this.#received.get(pid) ?? new Set();
            for (let number = since + 1; number <= Number(made); number++) {
                if (!received.has(number)) return false;
            }
            return this.#requests.every((request) => request.state !== 'open');
        };
        await this.#until(haveCome, 5_000);
        this.#waitedFor.set(pid, Math.max(since, Number(made)));
        // In the order of their numbers, the requests of a process that was started again after the ones before.
        const processes = [...new Set(this.#requests.map((request) => this.#orders.get(request)?.pid))];
        /** @type {(request: OutboundRequest) => number[]} */
        const keyOf = (request) => [
            processes.indexOf(this.#orders.get(request)?.pid),
            this.#orders.get(request)?.number ?? 0,
        ];
        const requests = structuredClone(
            this.#requests.splice(0).sort((a, b) => {
                const [ofA, ofB] = [keyOf(a), keyOf(b)];
                return ofA[0] - ofB[0] || ofA[1] - ofB[1];
            }),
        );
        // Whatever still waits for the test would wait for ever.
        this.release();
        this.#hold();
        return requests;
    }

    /** Environment variables that make a server send its outbound requests here. */
    get env() {
        const { port } = /** @type {import('node:net').AddressInfo} */ (this.#server.address());
        const preload = pathToFileURL(path.join(import.meta.dirname, 'outbound-preload.js')).href;
        return {
            CONTRACT_OUTBOUND_MOCK: `http://127.0.0.1:${port}`,
            CONTRACT_OUTBOUND_COUNT: this.#countFile,
            NODE_OPTIONS: `--import=${preload}`,
        };
    }

    /**
     * @returns {Promise<void>}
     */
    async stop() {
        this.#server.closeAllConnections();
        await new Promise((resolve) => this.#server.close(() => resolve(undefined)));
        fs.rmSync(path.dirname(this.#countFile), { recursive: true, force: true });
    }
}
