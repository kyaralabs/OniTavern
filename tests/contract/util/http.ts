import http from 'node:http';
import https from 'node:https';
import { performance } from 'node:perf_hooks';

/** An answer can be incomplete when the visitor leaves or the connection fails. */
export interface Exchange {
    status?: number;
    statusText?: string;
    /** Header names and values, as sent. */
    headers?: [string, string][];
    headersReceivedAt?: number;
    /** The body is still compressed if the server compressed it. */
    body?: Buffer;
    firstByteMs?: number;
    /** Error code when no complete answer came. */
    failed?: string;
    left?: boolean;
}

interface WireRequest {
    method: string;
    path: string;
    headers: Record<string, string>;
    body?: Buffer;
    timeoutMs?: number;
    onData?: () => void;
    /** Close the connection when this signal aborts, as a visitor who leaves the page. */
    leave?: AbortSignal;
}

/**
 * Sends one request and reads the whole answer, with nothing done for the caller: no redirect followed, no body
 * decompressed, no conditional request answered from a cache. `fetch` does all three.
 */
export function sendRequest(
    baseUrl: string,
    { method, path, headers, body, timeoutMs = 20_000, onData, leave }: WireRequest,
): Promise<Exchange> {
    const { protocol, hostname, port } = new URL(baseUrl);
    const client = protocol === 'https:' ? https : http;
    return new Promise((resolve) => {
        const start = performance.now();
        const fail = (error: NodeJS.ErrnoException) => resolve({ failed: error.code ?? error.message });
        /** What has come of the answer */
        const answer: Exchange & { headers: [string, string][]; body: Buffer } = { headers: [], body: Buffer.alloc(0) };
        const request = client.request(
            // A connection for each request, and any certificate: the tests make their own.
            {
                hostname: hostname.replace(/^\[|\]$/g, ''),
                port,
                method,
                path,
                headers,
                agent: false,
                rejectUnauthorized: false,
            },
            (response) => {
                answer.headersReceivedAt = Date.now();
                answer.status = response.statusCode;
                answer.statusText = response.statusMessage;
                for (let i = 0; i < response.rawHeaders.length; i += 2) {
                    answer.headers.push([response.rawHeaders[i], response.rawHeaders[i + 1]]);
                }
                response.on('data', (chunk) => {
                    answer.firstByteMs ??= performance.now() - start;
                    answer.body = Buffer.concat([answer.body, chunk]);
                    onData?.();
                });
                response.on('error', fail);
                response.on('end', () => resolve(answer));
            },
        );
        request.on('error', fail);
        leave?.addEventListener('abort', () => {
            resolve({ ...answer, left: true });
            request.destroy();
        });
        request.setTimeout(timeoutMs, () => request.destroy(Object.assign(new Error('TIMEOUT'), { code: 'TIMEOUT' })));
        request.end(body);
    });
}
