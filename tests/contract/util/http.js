import http from 'node:http';
import https from 'node:https';
import { performance } from 'node:perf_hooks';

/**
 * @typedef {object} Exchange What came back for a request
 * @property {number} [status] Status code
 * @property {string} [statusText] Status text
 * @property {[string, string][]} [headers] Header names and values, as sent
 * @property {number} [headersReceivedAt] When the headers arrived, in milliseconds since the epoch
 * @property {Buffer} [body] Body, as sent: still compressed if the server compressed it
 * @property {number} [firstByteMs] Time until the first byte of the body, if there is a body
 * @property {string} [failed] Error code, when no complete answer came: `ECONNRESET`, `TIMEOUT`...
 * @property {boolean} [left] Whether the caller closed the connection before the end. What had come is given.
 */

/**
 * Sends one request and reads the whole answer, with nothing done for the caller: no redirect followed, no body
 * decompressed, no conditional request answered from a cache. `fetch` does all three.
 * @param {string} baseUrl `http://127.0.0.1:1234`
 * @param {object} request
 * @param {string} request.method Method
 * @param {string} request.path Path and query, sent as they are
 * @param {Record<string, string>} request.headers Headers
 * @param {Buffer} [request.body] Body
 * @param {number} [request.timeoutMs] How long to wait for the whole answer
 * @param {() => void} [request.onData] Called each time a part of the body comes
 * @param {AbortSignal} [request.leave] Closes the connection when it aborts, as a visitor who leaves the page
 * @returns {Promise<Exchange>}
 */
export function sendRequest(baseUrl, { method, path, headers, body, timeoutMs = 20_000, onData, leave }) {
    const { protocol, hostname, port } = new URL(baseUrl);
    const client = protocol === 'https:' ? https : http;
    return new Promise((resolve) => {
        const start = performance.now();
        /** @type {(error: NodeJS.ErrnoException) => void} */
        const fail = (error) => resolve({ failed: error.code ?? error.message });
        /** @type {Exchange} What has come of the answer */
        const answer = { headers: [], body: Buffer.alloc(0) };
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
