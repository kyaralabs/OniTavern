/**
 * Two servers on copies of the same data: the reference, which is the commit named in `reference.json`, and the
 * candidate, which is the working tree. A contract test sends the same requests to both and fails when what they
 * answer, or what they leave in their data folders, differs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, afterEach, beforeAll, expect } from 'vitest';
import yaml from 'yaml';

import { normalizeVolatile, readDataState } from '../../util/data-state.js';
import { createDataRoot, REPO_ROOT, startServer } from '../../util/test-server.js';
import { ACCEPTED_DIFFERENCES, configDefaults, undoStatsRecount } from '../accepted-differences.js';
import { describeExchange, settleCookieLifetimes } from './describe.js';
import { sendRequest } from './http.js';
import { OutboundMock } from './outbound.js';
import { REFERENCE_DIRECTORY } from './reference.js';

/**
 * @typedef {object} PairOptions
 * @property {string} [userTemplate] User data folder that both servers start from. A new install if omitted.
 * @property {object} [config] Values of `config.yaml` that differ from the defaults
 * @property {Record<string, string>} [args] More command-line arguments for both servers, by name
 * @property {Record<string, string>} [env] More environment variables for both servers
 * @property {string} [origin] Where the arguments make the servers listen, see `startServer`
 */

/**
 * @typedef {object} RequestSpec A request, as a test writes it
 * @property {string} [method] `GET` if omitted, `POST` when there is a body
 * @property {string} [schemaIssue] Exact error detail when only the candidate must refuse this request
 * @property {string} path Path and query, sent as they are
 * @property {Record<string, string>} [headers] Headers. They win over the ones the visitor adds.
 * @property {any} [json] Body to send as JSON
 * @property {FormData} [form] Body to send as a multipart form
 * @property {string | Buffer} [body] Body to send as it is
 * @property {boolean} [csrf] False to leave the visitor's CSRF token out
 * @property {boolean} [cookies] False to leave the visitor's cookies out
 * @property {(body: Buffer) => any} [describeBody] Describes the body of the answer, for a kind of body that
 * differs from one run to the next, such as an archive, or `describePicture` for a picture the server encodes
 * @property {(description: import('./describe.js').Description) => import('./describe.js').Description} [settle]
 * Changes what is compared of the answer, for a route that puts a random value in it
 * @property {number} [timeoutMs] How long to wait for the answer
 * @property {() => void} [onData] Called each time a part of the answer comes
 * @property {AbortSignal} [leave] Closes the connection when it aborts, as a visitor who leaves the page. What had
 * come of the answer is compared.
 */

/**
 * @typedef {import('./describe.js').Description & { json: any, text: string, raw: import('./http.js').Exchange }} Answer
 * What the candidate answered, once it is known to be what the reference answered: its description, its body as
 * JSON (undefined if it is not JSON) and as text, and the answer as it was sent.
 */

const NAMES = /** @type {const} */ (['reference', 'candidate']);

/** One of the two servers. */
class Side {
    /** @type {'reference' | 'candidate'} */
    name;
    /** @type {string} */
    serverDirectory;
    /** @type {string} */
    dataRoot;
    /** @type {PairOptions} */
    options;
    /** @type {Awaited<ReturnType<typeof startServer>>} */
    server;
    /** @type {number} When the server was first started */
    since = Date.now();
    /** @type {Map<string, object>} What was read of the files of the data folder, see `readDataState` */
    dataCache = new Map();
    /** Stands in for every machine the server talks to, and keeps what the server asked them. */
    outbound = new OutboundMock();
    /** Whether the server is to be started again before the data folders are compared, see `Visitor.send`. */
    restartDue = false;

    /**
     * @param {'reference' | 'candidate'} name
     * @param {PairOptions} options
     */
    constructor(name, options) {
        this.name = name;
        this.options = options;
        this.serverDirectory = name === 'reference' ? REFERENCE_DIRECTORY : REPO_ROOT;
        this.dataRoot = createDataRoot({ userTemplate: options.userTemplate });
        if (options.config) {
            fs.writeFileSync(path.join(this.dataRoot, 'config.yaml'), yaml.stringify(options.config));
        }
    }

    async start() {
        const { serverDirectory, dataRoot } = this;
        const { args, origin } = this.options;
        const env = { ...this.outbound.env, ...this.options.env };
        const isFirst = !this.server;
        this.restartDue = false;
        const recount = this.name === 'reference' && !fs.existsSync(path.join(this.userDirectory, 'stats.json'));
        this.server = await startServer({ serverDirectory, dataRoot, args, env, origin });
        if (recount) undoStatsRecount(this.userDirectory);
        if (isFirst) {
            // Files written in the same instant have the same time or not, as it falls, and the server orders some
            // lists by that time. Each file that was copied, or written by the server as it started, gets a time
            // of its own, the same on both servers.
            fs.readdirSync(dataRoot, { recursive: true, encoding: 'utf8' })
                .sort()
                .forEach((file, index) => {
                    const time = new Date(Date.UTC(2026, 0, 1) + index * 1000);
                    fs.utimesSync(path.join(dataRoot, file), time, time);
                });
        }
    }

    get url() {
        return this.server.url;
    }

    get port() {
        return this.server.port;
    }

    /** The user data folder of the default user. */
    get userDirectory() {
        return path.join(this.dataRoot, 'default-user');
    }
}

/**
 * Files of a data folder that are not compared: what they hold is random, a record of the time, or a copy.
 * @type {RegExp[]}
 */
const UNCOMPARED_FILES = [
    // The secret that signs the session cookies.
    /^cookie-secret\.txt$/,
    // The requests received, with the time of each.
    /^access\.log$/,
    // What was read of the characters, kept under a name made of the path of each file and the time it was changed.
    /^_cache\/characters\//,
];

/**
 * @param {Side} side
 * @param {string} file Path of a file of the accounts' storage, from the data folder
 * @returns {any} The record of the account that the file holds, without its random parts
 */
function describeRecord(side, file) {
    const record = JSON.parse(fs.readFileSync(path.join(side.dataRoot, file), 'utf8'));
    for (const key of ['salt', 'password']) {
        if (record.value?.[key]) {
            record.value[key] = '<set>';
        }
    }
    return record;
}

/**
 * @param {Side} side
 * @returns {Promise<Record<string, any>>} What the data folder of the server holds, in a form that is the same
 * on both servers when they hold the same data
 */
async function describeData(side) {
    const state = await readDataState(side.dataRoot, side.dataCache);
    /** @type {Record<string, any>} */
    const described = {};
    /** @type {string[]} */
    const leftUploads = [];
    for (const [file, value] of Object.entries(state)) {
        if (UNCOMPARED_FILES.some((x) => x.test(file))) {
            continue;
        }
        // An upload that was left behind has a random name: the ones that were left are told apart by what they hold.
        if (/^_uploads\/[0-9a-f]{32}$/.test(file)) {
            leftUploads.push(JSON.stringify(value));
            continue;
        }
        described[file] = /^_storage\//.test(file) ? describeRecord(side, file) : value;
    }
    leftUploads.sort().forEach((value, index) => (described[`_uploads/<upload ${index + 1}>`] = JSON.parse(value)));
    const text = JSON.stringify(described).replaceAll(JSON.stringify(side.dataRoot).slice(1, -1), '<dataRoot>');
    // The names of the files too: some hold the time they were made at.
    return normalizeVolatile(JSON.parse(text), { since: side.since });
}

/**
 * @param {Side} side A server whose answer did not come
 * @param {string} failure The error code of the request
 * @returns {Promise<boolean>} Whether the server has stopped. A connection that a server which stops has closed is
 * known a moment before the end of its process, so that end is waited for.
 */
async function hasStopped(side, failure) {
    const until = Date.now() + (['ECONNRESET', 'ECONNREFUSED', 'EPIPE'].includes(failure) ? 2_000 : 0);
    while (!side.server.hasExited() && Date.now() < until) {
        await delay(10);
    }
    return side.server.hasExited();
}

/**
 * Someone who talks to both servers, with a session of their own on each: the cookies each server set, and the
 * CSRF token each gave.
 */
class Visitor {
    /** @type {Pair} */
    #pair;
    /** @type {Record<string, Map<string, string>>} Cookies each server set, by the name of the server */
    #cookies = { reference: new Map(), candidate: new Map() };
    /** @type {Record<string, string>} CSRF token each server gave, by the name of the server */
    #tokens = {};

    /**
     * @param {Pair} pair
     */
    constructor(pair) {
        this.#pair = pair;
    }

    /**
     * Asks both servers for a CSRF token, as the app does when it loads, and sends it with the next requests.
     * @returns {Promise<this>}
     */
    async open() {
        await this.same({ path: '/csrf-token' });
        return this;
    }

    /**
     * Sends a request to both servers and checks that they answer the same.
     * @param {RequestSpec | ((side: Side) => RequestSpec)} spec The request, or a function that gives it for each
     * server when it has to hold something only that server knows
     * @param {number} [status] The status both must answer with, so that a test whose request is refused early
     * does not pass for the wrong reason
     * @returns {Promise<Answer>} What both answered
     */
    async same(spec, status) {
        const answers = await this.send(spec);
        const issue = answers.candidate.request.schemaIssue;
        if (!issue) return this.compare(answers, status);

        // Only a named probe may differ. The status argument (or routes-answers*.txt
        // for generated probes) still pins the original answer.
        const { reference, candidate } = answers;
        const { method, path } = candidate.request;
        const label = method + ' ' + path;
        settleCookieLifetimes(reference.description, candidate.description);
        if (status !== undefined) expect(reference.description.status, label).toBe(status);
        const json = { error: 'Invalid request: ' + issue };
        const bytes = Buffer.from(JSON.stringify(json));
        const headers = { ...reference.description.headers };
        delete headers.etag;
        headers['content-type'] = ['application/json'];
        if (method === 'HEAD') delete headers['content-length'];
        else headers['content-length'] = [String(bytes.length)];
        // Express adds a policy to HTML error pages. A JSON response varies by encoding,
        // even when it replaces a 204 that had no body.
        if (
            reference.description.headers?.['content-type']?.[0].startsWith('text/html') &&
            headers['content-security-policy']?.[0] === "default-src 'none'"
        )
            delete headers['content-security-policy'];
        if (reference.description.status === 204 && headers.vary?.[0] === 'Origin')
            headers.vary = ['Origin, Accept-Encoding'];
        expect(candidate.description, label).toEqual({
            status: 400,
            statusText: 'Bad Request',
            headers,
            body: method === 'HEAD' ? '' : { json },
        });
        expect(candidate.exchange.body.toString(), label).toBe(method === 'HEAD' ? '' : bytes.toString());
        return {
            ...reference.description,
            json: reference.description.body?.json,
            text: reference.description.body?.text ?? '',
            raw: reference.exchange,
        };
    }

    /**
     * Checks that both servers answered the same, once the accepted differences are settled: for a test that needs
     * what each server sent, from `send`.
     * @param {Awaited<ReturnType<Visitor['send']>>} answers What `send` gave
     * @param {number} [status] The status both must answer with
     * @returns {Answer} What both answered
     */
    compare({ reference, candidate }, status) {
        const { method, path } = candidate.request;
        const label = `${method} ${path}`;
        settleCookieLifetimes(reference.description, candidate.description);
        for (const accepted of ACCEPTED_DIFFERENCES) {
            if (accepted.routes.test(`${method} ${path.split('?')[0]}`)) {
                accepted.settle(reference.description, candidate.description, candidate.request);
            }
        }
        expect(candidate.description, `${label}: the candidate (first) does not answer as the reference`).toEqual(
            reference.description,
        );
        if (status !== undefined) {
            expect(candidate.description.status, `${label}: ${JSON.stringify(candidate.description.body)}`).toBe(
                status,
            );
        }

        const text = typeof candidate.description.body?.text === 'string' ? candidate.description.body.text : '';
        return { ...candidate.description, json: candidate.description.body?.json, text, raw: candidate.exchange };
    }

    /**
     * Sends a request to both servers, without comparing what they answer.
     * @param {RequestSpec | ((side: Side) => RequestSpec)} spec The request
     * @returns {Promise<Record<'reference' | 'candidate', { request: { method: string, path: string, headers: Record<string, string>, schemaIssue?: string }, exchange: import('./http.js').Exchange, description: import('./describe.js').Description }>>}
     */
    async send(spec) {
        // A form is turned into bytes once, so that both servers get the same boundary.
        const shared = typeof spec === 'function' ? null : await toRequest(spec);
        const [reference, candidate] = await Promise.all(
            NAMES.map(async (name) => {
                const side = this.#pair[name];
                const ofSide = typeof spec === 'function' ? spec(side) : spec;
                const request = shared ?? (await toRequest(ofSide));
                const headers = { ...request.headers };
                const cookies = [...this.#cookies[name]].map(([key, value]) => `${key}=${value}`).join('; ');
                if (cookies && ofSide.cookies !== false) {
                    headers.cookie = cookies;
                }
                if (this.#tokens[name] && ofSide.csrf !== false && !['GET', 'HEAD'].includes(request.method)) {
                    headers['x-csrf-token'] = this.#tokens[name];
                }
                Object.assign(headers, ofSide.headers);

                const { timeoutMs, onData, leave } = ofSide;
                const exchange = await sendRequest(side.url, { ...request, headers, timeoutMs, onData, leave });
                this.#remember(name, request.path, exchange);
                const { dataRoot, serverDirectory, port, since } = side;
                const facts = { dataRoot, serverDirectory, port, since, secrets: [this.#tokens[name]].filter(Boolean) };
                const { describeBody, settle = (/** @type {any} */ described) => described } = ofSide;
                const candidate = name === 'candidate' ? request : undefined;
                const description =
                    candidate && ofSide.schemaIssue
                        ? await describeExchange(exchange, facts, { candidate })
                        : settle(await describeExchange(exchange, facts, { candidate, describeBody }));
                if (exchange.failed && (await hasStopped(side, exchange.failed))) {
                    // The request stopped the server. Say so, and start it again for the requests that follow.
                    description.crashed = true;
                    await side.start();
                }
                return { request: { ...request, headers, schemaIssue: ofSide.schemaIssue }, exchange, description };
            }),
        );
        if (reference.description.crashed !== candidate.description.crashed) {
            // Only one server stopped and was started again. A server changes some of its files when it starts,
            // so the other is started again too before the data folders are compared: not now, so that the test
            // goes on with the server that answered.
            this.#pair[reference.description.crashed ? 'candidate' : 'reference'].restartDue = true;
        }
        return { reference, candidate };
    }

    /**
     * Keeps the cookies and the CSRF token that a server sent.
     * @param {string} name Name of the server
     * @param {string} path Path of the request
     * @param {import('./http.js').Exchange} exchange What the server answered
     */
    #remember(name, path, exchange) {
        for (const [header, value] of exchange.headers ?? []) {
            if (header.toLowerCase() === 'set-cookie') {
                const pair = value.split(';')[0];
                const [key, cookie] = [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)];
                if (cookie) {
                    this.#cookies[name].set(key, cookie);
                } else {
                    this.#cookies[name].delete(key);
                }
            }
        }
        if (path.split('?')[0] === '/csrf-token' && exchange.status === 200) {
            this.#tokens[name] = JSON.parse(exchange.body.toString('utf8')).token;
        }
    }
}

/**
 * @param {RequestSpec} spec A request, as a test writes it
 * @returns {Promise<{ method: string, path: string, headers: Record<string, string>, body?: Buffer }>} The request
 * to send
 */
async function toRequest(spec) {
    /** @type {Record<string, string>} */
    const headers = {};
    /** @type {Buffer | undefined} */
    let body;
    if (spec.json !== undefined) {
        body = Buffer.from(JSON.stringify(spec.json));
        headers['content-type'] = 'application/json';
    } else if (spec.form) {
        const encoded = new Response(spec.form);
        body = Buffer.from(await encoded.arrayBuffer());
        headers['content-type'] = encoded.headers.get('content-type');
    } else if (spec.body !== undefined) {
        body = Buffer.from(spec.body);
    }
    if (body) {
        headers['content-length'] = String(body.length);
    }
    return { method: spec.method ?? (body ? 'POST' : 'GET'), path: spec.path, headers, body };
}

/** The two servers. */
export class Pair {
    /** @type {Side} */
    reference;
    /** @type {Side} */
    candidate;

    /**
     * @param {PairOptions} [options]
     * @returns {Promise<Pair>} Two servers that have started
     */
    static async start(options = {}) {
        const pair = new Pair();
        pair.reference = new Side('reference', options);
        pair.candidate = new Side('candidate', options);
        await Promise.all([pair.reference.outbound.start(), pair.candidate.outbound.start()]);
        await Promise.all([pair.reference.start(), pair.candidate.start()]);
        return pair;
    }

    /**
     * Check and undo a write made only by the reference for a refused request.
     * @param {string} relative File in the default user's data
     * @param {Buffer | string} expected Bytes written by the reference
     */
    expectReferenceFile(relative, expected) {
        const original = path.join(this.reference.userDirectory, relative);
        expect(fs.readFileSync(original).equals(Buffer.from(expected)), relative).toBe(true);
        expect(fs.existsSync(path.join(this.candidate.userDirectory, relative)), relative).toBe(false);
        fs.unlinkSync(original);
    }

    /**
     * @returns {Visitor} A visitor with no session yet
     */
    visitor() {
        return new Visitor(this);
    }

    /**
     * Does the same thing to the data of both servers, such as adding a file.
     * @param {(side: Side) => void} change
     */
    eachSide(change) {
        change(this.reference);
        change(this.candidate);
    }

    /**
     * Checks that both servers hold the same data.
     */
    async sameData() {
        for (const side of [this.reference, this.candidate]) {
            if (side.restartDue) {
                expect(side.server.hasExited(), `the ${side.name} stopped after it answered`).toBe(false);
                await side.server.stop();
                await side.start();
            }
        }
        const [reference, candidate] = await Promise.all([describeData(this.reference), describeData(this.candidate)]);
        const config = reference['config.yaml'];
        config.text = configDefaults(config.text, this.reference.options.config);
        expect(candidate, 'the data folder of the candidate (first) is not that of the reference').toEqual(reference);
    }

    /**
     * Sets what answers the requests that both servers make to other machines. Without it, they get a 404.
     * @param {import('./outbound.js').OutboundAnswer | null} answer
     */
    answerOutbound(answer) {
        this.eachSide((side) => (side.outbound.answer = answer));
    }

    /**
     * Checks that both servers made the same requests to other machines, once each request has its answer or was
     * given up by the server, and forgets them.
     * @param {(requests: import('./outbound.js').OutboundRequest[]) => import('./outbound.js').OutboundRequest[]} [describe]
     * Changes the requests before the comparison, for a route that puts a random value in what it asks
     * @returns {Promise<import('./outbound.js').OutboundRequest[]>} The requests the candidate made
     */
    async sameOutbound(describe = (requests) => requests) {
        const [reference, candidate] = await Promise.all(
            [this.reference, this.candidate].map(async (side) => describe(await side.outbound.takeRequests())),
        );
        for (const [name, requests] of Object.entries({ reference, candidate })) {
            const open = requests.filter((request) => request.state === 'open').map((request) => request.url);
            expect(open, `the ${name} still waits for an answer from other machines`).toEqual([]);
        }
        expect(candidate, 'the candidate (first) does not ask other machines what the reference asks').toEqual(
            reference,
        );
        return candidate;
    }

    /**
     * A rejected request used to reach a provider. Pin that call and check neither
     * an extra call nor a call from the candidate went out.
     * @param {string} expected The method and full URL of the reference request
     */
    async expectReferenceOutbound(expected) {
        const reference = await this.reference.outbound.takeRequests();
        expect(reference.map(({ method, url, state }) => [method + ' ' + url, state])).toEqual([
            [expected, 'answered'],
        ]);
        expect(await this.candidate.outbound.takeRequests()).toEqual([]);
        return reference;
    }

    async stop() {
        for (const side of [this.reference, this.candidate]) {
            await side.server?.stop();
            await side.outbound.stop();
            fs.rmSync(side.dataRoot, { recursive: true, force: true });
        }
    }
}

/**
 * Starts a pair of servers for the tests of a file, and stops it after them. After each test, the two servers must
 * hold the same data.
 * @param {PairOptions} [options]
 * @returns {{ pair: Pair, visitor: () => Visitor, open: () => Promise<Visitor> }} `pair` is set once the tests
 * run; `visitor` gives a visitor with no session, and `open` one that has asked for its CSRF token
 */
export function usePair(options) {
    /** @type {Pair} */
    let pair;
    beforeAll(async () => {
        pair = await Pair.start(options);
    }, 120_000);
    afterEach(async () => {
        try {
            await pair.sameOutbound();
        } finally {
            pair.answerOutbound(null);
        }
        await pair.sameData();
    });
    afterAll(() => pair?.stop());
    return {
        get pair() {
            return pair;
        },
        visitor: () => pair.visitor(),
        open: () => pair.visitor().open(),
    };
}
