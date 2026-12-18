/**
 * Loaded into a server under test before its own code (`node --import`). Sends every request the server makes to
 * another machine to the mock of the tests instead, with the address it was meant for in a header, so that no test
 * reaches a real provider and every request that would have left can be compared.
 *
 * The reference server loads this file too, from the working tree, so it uses nothing but Node itself.
 *
 * The agent that the server gave for a request is left out with its address, so the check of private addresses
 * (`src/private-request-filter.js`) and the proxy (`src/request-proxy.js`) do not run in these tests.
 */
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import process from 'node:process';
import { urlToHttpOptions } from 'node:url';

const mock = new URL(String(process.env.CONTRACT_OUTBOUND_MOCK));
/** The connections to the mock. The server's own agents are for the addresses the requests were meant for. */
const agent = new http.Agent();
const originalRequest = http.request;
/** How many requests the server has made. Each carries its number: the mock gets the ones made together in any order. */
let made = 0;

/**
 * Counts a request as it is made, before it can reach the mock, and writes the count where the mock reads it. A route
 * answers its visitor after it made its requests, so the mock knows how many to wait for once the visitor has the
 * answer. With the process: a server that is started again counts from 1.
 * @returns {string} The number of the request, with the process that made it
 */
function count() {
    made++;
    fs.writeFileSync(String(process.env.CONTRACT_OUTBOUND_COUNT), `${process.pid} ${made}`);
    return `${process.pid} ${made}`;
}

/**
 * @param {'http:' | 'https:'} protocol Protocol of the module that was called
 * @returns {typeof http.request} A `request` that asks the mock instead
 */
function toMock(protocol) {
    return /** @type {typeof http.request} */ (
        function request(/** @type {any[]} */ ...args) {
            // As Node reads them: an address, then options, then a callback, of which only one is needed.
            const callback = typeof args.at(-1) === 'function' ? args.pop() : undefined;
            const [first, second] = args;
            const options =
                typeof first === 'string' || first instanceof URL
                    ? { ...urlToHttpOptions(new URL(first)), ...second }
                    : { ...first };

            const host = options.hostname ?? options.host ?? 'localhost';
            const port = options.port ? `:${options.port}` : '';
            const target = `${options.protocol ?? protocol}//${host}${port}${options.path ?? '/'}`;

            const headers = Array.isArray(options.headers)
                ? Object.fromEntries(options.headers)
                : { ...options.headers };
            headers['x-contract-target'] = target;
            headers['x-contract-order'] = count();
            return originalRequest.call(
                http,
                {
                    ...options,
                    protocol: 'http:',
                    host: mock.hostname,
                    hostname: mock.hostname,
                    port: mock.port,
                    agent,
                    headers,
                    // Other ways to say where a request goes.
                    socketPath: undefined,
                    createConnection: undefined,
                    lookup: undefined,
                },
                callback,
            );
        }
    );
}

http.request = toMock('http:');
https.request = toMock('https:');
/** @type {(module: any) => any} */
const get =
    (module) =>
    (/** @type {any[]} */ ...args) =>
        module.request(...args).end();
http.get = get(http);
https.get = get(https);
// For the modules that import `request` by name.
syncBuiltinESMExports();

// The `fetch` of Node does not go through the functions above.
const originalFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
    const request = new Request(input, init);
    const target = new URL(request.url);
    const headers = new Headers(request.headers);
    headers.set('x-contract-target', target.href);
    headers.set('x-contract-order', count());
    const address = new URL(mock);
    address.pathname = target.pathname;
    address.search = target.search;
    return originalFetch(address, {
        method: request.method,
        headers,
        body: request.body,
        signal: request.signal,
        // `fetch` would follow a redirect by itself, to the address that the answer names.
        redirect: request.redirect === 'manual' ? 'manual' : 'error',
        // @ts-expect-error Node asks for it when the body is a stream
        duplex: 'half',
    });
};

// Whatever makes a connection by another way, HTTP/2 for one, is refused: nothing but the mock can be reached.
const originalConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = /** @type {typeof originalConnect} */ (
    function connect(/** @type {any[]} */ ...args) {
        // As Node reads them: options, or a port and a host, or the path of a socket file. Node itself gives them
        // in an array.
        const [first, second] = Array.isArray(args[0]) ? args[0] : args;
        const {
            port,
            host = 'localhost',
            path,
        } = typeof first === 'object'
            ? first
            : typeof first === 'string'
              ? { path: first }
              : { port: first, host: typeof second === 'string' ? second : undefined };
        if (!path && String(port) === mock.port && host === mock.hostname) {
            return originalConnect.apply(this, /** @type {any} */ (args));
        }
        const refused = new Error(`A server under test may not connect to ${path ?? `${host}:${port}`}`);
        process.nextTick(() => this.destroy(Object.assign(refused, { code: 'ECONNREFUSED' })));
        return this;
    }
);
