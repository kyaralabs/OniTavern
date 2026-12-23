import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { isUtf8 } from 'node:buffer';
import { pathToFileURL } from 'node:url';
import type { AddressInfo } from 'node:net';

/** What the server asked of another machine. */
export interface OutboundRequest<Body = unknown> {
    method: string;
    url: string;
    headers: http.IncomingHttpHeaders;
    /** Once complete, the request body as JSON, text, or the length and digest of its bytes. */
    body?: Body;
    /** Dropped means the connection closed before the whole answer was sent. */
    state: 'open' | 'answered' | 'dropped';
}

/** The mock only calls an answer after receiving the entire body. */
type ReceivedRequest<Body> = OutboundRequest<Body> & { body: Body };

export type OutboundAnswer<Body = unknown> = (
    request: ReceivedRequest<Body>,
    response: http.ServerResponse,
    mock: OutboundMock,
) => void | Promise<void>;

/** A status and JSON value or a function for each method and path. Other paths get a 404. */
export function provider<Body = unknown>(
    table: Record<string, [number, unknown] | OutboundAnswer<Body>>,
): OutboundAnswer<Body> {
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

function describeBody(body: Buffer, type: string): unknown {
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
 * Stands in for every machine that a server under test talks to. With `outbound-preload.ts` loaded, the server
 * sends it every request it makes, whatever address the request was meant for.
 */
export class OutboundMock {
    #server?: http.Server;
    /** The requests received, in the order in which they came */
    #requests: OutboundRequest[] = [];
    /** The process that made each, and its number */
    #orders = new WeakMap<OutboundRequest, { pid: string; number: number }>();
    /** The numbers of the requests that have come from each process of the server */
    #received = new Map<string, Set<number>>();
    /** For each process, the number up to which a take has waited for the requests */
    #waitedFor = new Map<string, number>();
    /** Where the server writes how many requests it has made: its process, then the count */
    #countFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'contract-outbound-')), 'count');
    /** Called when a request comes, or when one gets its answer or is dropped */
    #watchers: (() => void)[] = [];
    #hold = Promise.withResolvers<void>();

    get released() {
        return this.#hold.promise;
    }

    release() {
        this.#hold.resolve();
    }

    /** What answers the requests. Until a test sets it, every request gets a 404. */
    answer: OutboundAnswer | null = null;

    async start() {
        const server = http.createServer((incoming, response) => {
            const headers = { ...incoming.headers };
            const url = String(headers['x-contract-target']);
            const [pid, number] = String(headers['x-contract-order']).split(' ');
            const type = headers['content-type'] ?? '';
            CONNECTION_HEADERS.forEach((name) => delete headers[name]);
            if (headers['content-type']) {
                headers['content-type'] = type.replace(/boundary=("?)[^";]+\1/, 'boundary=<boundary>');
            }
            // Known from its first line, so that a test which ends while the body comes still counts it.
            const request: OutboundRequest = { method: String(incoming.method), url, headers, state: 'open' };
            this.#requests.push(request);
            this.#orders.set(request, { pid, number: Number(number) });
            this.#received.set(pid, (this.#received.get(pid) ?? new Set()).add(Number(number)));
            // The answer of the test that was running when the request came, not of the one after it.
            const answer = this.answer;
            response.on('close', () => {
                request.state = response.writableFinished ? 'answered' : 'dropped';
                this.#changed();
            });

            const chunks: Buffer[] = [];
            incoming.on('data', (chunk) => chunks.push(chunk));
            incoming.on('end', () => {
                const received = Object.assign(request, { body: describeBody(Buffer.concat(chunks), type) });
                this.#changed();
                if (answer) {
                    void answer(received, response, this);
                } else {
                    response.writeHead(404, { 'content-type': 'application/json' });
                    response.end(JSON.stringify({ error: { message: 'The mock has no answer for this request.' } }));
                }
            });
        });
        this.#server = server;
        await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
    }

    #changed() {
        this.#watchers.splice(0).forEach((watcher) => watcher());
    }

    /** Wait for the predicate or the timeout. */
    async #until(isTrue: () => boolean, timeoutMs: number) {
        const end = AbortSignal.timeout(timeoutMs);
        while (!isTrue() && !end.aborted) {
            await new Promise((resolve) => {
                this.#watchers.push(() => resolve(undefined));
                end.addEventListener('abort', resolve, { once: true });
            });
        }
    }

    /** Resolves when the server has made a request */
    asked() {
        return this.#until(() => this.#requests.some((request) => 'body' in request), 10_000);
    }

    /**
     * Gives the requests received, as they are now, in the order in which the server made them, and forgets them.
     * Waits first until every request that the server has made since the last take has come, and none is `open`: a
     * request that the server leaves open, or that never comes, is waited for five seconds, once. A server that asks
     * two machines at once, and answers when the first has failed, has made the second request by then, and the mock
     * may not have read it yet.
     */
    async takeRequests<Body = unknown>(): Promise<OutboundRequest<Body>[]>;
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
        const keyOf = (request: OutboundRequest) => [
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
        this.#hold = Promise.withResolvers<void>();
        return requests;
    }

    get #serverOrThrow() {
        if (!this.#server) throw new Error('The outbound mock has not started');
        return this.#server;
    }

    /** Environment variables that make a server send its outbound requests here. */
    get env() {
        const { port } = this.#serverOrThrow.address() as AddressInfo;
        const preload = pathToFileURL(path.join(import.meta.dirname, 'outbound-preload.ts')).href;
        return {
            CONTRACT_OUTBOUND_MOCK: `http://127.0.0.1:${port}`,
            CONTRACT_OUTBOUND_COUNT: this.#countFile,
            NODE_OPTIONS: `--import=${preload}`,
        };
    }

    async stop() {
        this.#serverOrThrow.closeAllConnections();
        await new Promise((resolve) => this.#serverOrThrow.close(() => resolve(undefined)));
        fs.rmSync(path.dirname(this.#countFile), { recursive: true, force: true });
    }
}
