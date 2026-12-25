/**
 * Two servers on copies of the same data: the reference, which is the commit named in `reference.json`, and the
 * candidate, which is the working tree. A contract test sends the same requests to both and fails when what they
 * answer, or what they leave in their data folders, differs.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, afterEach, beforeAll, expect } from 'vitest';
import yaml from 'yaml';

import { normalizeVolatile, readDataState, type FileState } from '../../util/data-state.ts';
import { createDataRoot, REPO_ROOT, startServer } from '../../util/test-server.ts';
import {
    ACCEPTED_DIFFERENCES,
    configDefaults,
    undoStatsRecount,
    type ConfigOverrides,
} from '../accepted-differences.ts';
import {
    describeExchange,
    settleCookieLifetimes,
    type Description,
    type ResponseDescription,
    type DescriptionOptions,
} from './describe.ts';
import { sendRequest, type Exchange, type Received } from './http.ts';
import { OutboundMock, type OutboundAnswer, type OutboundRequest } from './outbound.ts';
import { REFERENCE_DIRECTORY } from './reference.ts';

interface PairOptions {
    /** Both servers start with a fresh install when no user data folder is supplied. */
    userTemplate?: string;
    config?: ConfigOverrides;
    args?: Record<string, string>;
    env?: Record<string, string>;
    origin?: string;
}

/** A request as a test writes it. */
export interface RequestSpec {
    /** Defaults to POST with a body, GET without one. */
    method?: string;
    /** Exact error detail when only the candidate must refuse the request. */
    schemaIssue?: string;
    path: string;
    /** Override the headers the visitor adds. */
    headers?: Record<string, string>;
    json?: unknown;
    form?: FormData;
    body?: string | Buffer;
    csrf?: boolean;
    cookies?: boolean;
    describeBody?: DescriptionOptions['describeBody'];
    /** Remove random values before comparing the answers. */
    settle?: (description: Description) => Description;
    timeoutMs?: number;
    onData?: () => void;
    leave?: AbortSignal;
}

/** A per-server function supplies values that differ between the two systems, such as a generated ID. */
type Probe = RequestSpec | ((side: Side) => RequestSpec);
type Replies = Awaited<ReturnType<Visitor['send']>>;

/** Ask for the same HTML at its new address on the candidate and the original one on the reference. */
export function oldPage(path = '/', headers?: RequestSpec['headers'], method = 'GET'): Probe {
    return ({ name }) => ({
        method,
        path: name === 'reference' ? path : '/old' + path.replace(/^\/(?=\?|$)/, ''),
        headers,
    });
}

/** Tests specify the JSON shape they read. The raw exchange keeps the original bytes. */
export type Answer<Json = unknown> = Description & { json: Json; text: string; raw: Exchange };

/** A checked HTTP status rules out a connection failure, even for an empty response. */
type CheckedAnswer<Json> = Answer<Json> & ResponseDescription & { status: number; raw: Received };

const NAMES = ['reference', 'candidate'] as const;

/** One of the two servers. */
class Side {
    name: 'reference' | 'candidate';
    serverDirectory: string;
    dataRoot: string;
    options: PairOptions;
    #server?: Awaited<ReturnType<typeof startServer>>;
    /** When the server was first started */
    since = Date.now();
    /** What was read of the files of the data folder, see `readDataState` */
    dataCache = new Map<string, FileState>();
    /** Stands in for every machine the server talks to, and keeps what the server asked them. */
    outbound = new OutboundMock();
    /** Whether the server is to be started again before the data folders are compared, see `Visitor.send`. */
    restartDue = false;

    constructor(name: 'reference' | 'candidate', options: PairOptions) {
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
        const isFirst = !this.#server;
        this.restartDue = false;
        const recount = this.name === 'reference' && !fs.existsSync(path.join(this.userDirectory, 'stats.json'));
        this.#server = await startServer({ serverDirectory, dataRoot, args, env, origin });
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

    get server() {
        if (!this.#server) throw new Error(`The ${this.name} server has not started`);
        return this.#server;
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

/** Files of a data folder that are not compared: what they hold is random, a record of the time, or a copy. */
const UNCOMPARED_FILES = [
    // The secret that signs the session cookies.
    /^cookie-secret\.txt$/,
    // The requests received, with the time of each.
    /^access\.log$/,
    // What was read of the characters, kept under a name made of the path of each file and the time it was changed.
    /^_cache\/characters\//,
];

/** The record of the account that the file holds, without its random parts */
function describeRecord(side: Side, file: string): unknown {
    const record = JSON.parse(fs.readFileSync(path.join(side.dataRoot, file), 'utf8'));
    for (const key of ['salt', 'password']) {
        if (record.value?.[key]) {
            record.value[key] = '<set>';
        }
    }
    return record;
}

/** Describe the data folder so that equivalent files compare equal across servers. */
async function describeData(side: Side) {
    const state = await readDataState(side.dataRoot, side.dataCache);
    const described: Record<string, unknown> = {};
    const leftUploads: string[] = [];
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
    return normalizeVolatile(JSON.parse(text) as unknown, { since: side.since }) as { 'config.yaml': { text: string } };
}

/**
 * Whether the server has stopped. A connection that a server which stops has closed is
 * known a moment before the end of its process, so that end is waited for.
 */
async function hasStopped(side: Side, failure: string): Promise<boolean> {
    const until = Date.now() + (['ECONNRESET', 'ECONNREFUSED', 'EPIPE'].includes(failure) ? 2_000 : 0);
    while (!side.server.hasExited() && Date.now() < until) {
        await delay(10);
    }
    return side.server.hasExited();
}

export type { Visitor };

/**
 * Someone who talks to both servers, with a session of their own on each: the cookies each server set, and the
 * CSRF token each gave.
 */
class Visitor {
    #pair: Pair;
    /** Cookies each server set, by the name of the server */
    #cookies: Record<string, Map<string, string>> = { reference: new Map(), candidate: new Map() };
    /** CSRF token each server gave, by the name of the server */
    #tokens: Record<string, string> = {};

    constructor(pair: Pair) {
        this.#pair = pair;
    }

    /** Asks both servers for a CSRF token, as the app does when it loads, and sends it with the next requests. */
    async open() {
        await this.same({ path: '/csrf-token' });
        return this;
    }

    /** Also pin the expected status to catch a request that both servers refuse too early. */
    async same<Body extends Record<string, unknown>>(
        spec: RequestSpec & { describeBody: (body: Buffer) => Body | Promise<Body> },
        status: number,
    ): Promise<CheckedAnswer<unknown> & { body: Body }>;
    async same<Json = unknown>(spec: Probe, status: number): Promise<CheckedAnswer<Json>>;
    async same<Json = unknown>(spec: Probe, status?: number): Promise<Answer<Json>>;
    async same(spec: Probe, status?: number) {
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
        assert.ok(candidate.exchange.body, label);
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
     */
    compare<Json = unknown>(answers: Replies, status: number): CheckedAnswer<Json>;
    compare<Json = unknown>(answers: Replies, status?: number): Answer<Json>;
    compare({ reference, candidate }: Replies, status?: number) {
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

    /** Sends a request to both servers, without comparing what they answer. */
    async send(spec: Probe) {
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
                const { describeBody, settle = (described: Description) => described } = ofSide;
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

    /** Keeps the cookies and the CSRF token that a server sent. */
    #remember(name: string, path: string, exchange: Exchange) {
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

/** Encode a request once so both servers receive the same bytes. */
async function toRequest(spec: RequestSpec) {
    const headers: Record<string, string> = {};
    let body: Buffer | undefined;
    if (spec.json !== undefined) {
        body = Buffer.from(JSON.stringify(spec.json));
        headers['content-type'] = 'application/json';
    } else if (spec.form) {
        const encoded = new Response(spec.form);
        body = Buffer.from(await encoded.arrayBuffer());
        const type = encoded.headers.get('content-type');
        assert.ok(type, 'A multipart form must have a content type');
        headers['content-type'] = type;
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
    reference: Side;
    candidate: Side;

    private constructor(options: PairOptions) {
        this.reference = new Side('reference', options);
        this.candidate = new Side('candidate', options);
    }

    /** Two servers that have started */
    static async start(options: PairOptions = {}) {
        const pair = new Pair(options);
        await Promise.all([pair.reference.outbound.start(), pair.candidate.outbound.start()]);
        await Promise.all([pair.reference.start(), pair.candidate.start()]);
        return pair;
    }

    /** Check and undo a write made only by the reference for a refused request. */
    expectReferenceFile(relative: string, expected: Buffer | string) {
        const original = path.join(this.reference.userDirectory, relative);
        expect(fs.readFileSync(original).equals(Buffer.from(expected)), relative).toBe(true);
        expect(fs.existsSync(path.join(this.candidate.userDirectory, relative)), relative).toBe(false);
        fs.unlinkSync(original);
    }

    /** A visitor with no session yet */
    visitor() {
        return new Visitor(this);
    }

    /** Does the same thing to the data of both servers, such as adding a file. */
    eachSide(change: (side: Side) => void) {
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

    /** Sets what answers the requests that both servers make to other machines. Without it, they get a 404. */
    answerOutbound<Body = unknown>(answer: OutboundAnswer<Body> | null): void;
    answerOutbound(answer: OutboundAnswer | null) {
        this.eachSide((side) => (side.outbound.answer = answer));
    }

    /**
     * Checks that both servers made the same requests to other machines, once each request has its answer or was
     * given up by the server, and forgets them.
     */
    async sameOutbound<Body = unknown>(
        describe?: (requests: OutboundRequest[]) => OutboundRequest[],
    ): Promise<OutboundRequest<Body>[]>;
    async sameOutbound(describe: (requests: OutboundRequest[]) => OutboundRequest[] = (requests) => requests) {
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
     */
    async expectReferenceOutbound(expected: string) {
        const reference = await this.reference.outbound.takeRequests();
        expect(reference.map(({ method, url, state }) => [method + ' ' + url, state])).toEqual([
            [expected, 'answered'],
        ]);
        expect(await this.candidate.outbound.takeRequests()).toEqual([]);
        return reference;
    }

    async stop() {
        for (const side of [this.reference, this.candidate]) {
            await side.server.stop();
            await side.outbound.stop();
            fs.rmSync(side.dataRoot, { recursive: true, force: true });
        }
    }
}

/**
 * Starts a pair of servers for the tests of a file, and stops it after them. After each test, the two servers must
 * hold the same data.
 */
export function usePair(options?: PairOptions) {
    let pair: Pair;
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
