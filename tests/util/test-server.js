import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Where the tests keep what they write, ignored by Git. */
export const CACHE_ROOT = path.join(REPO_ROOT, 'tests', '.cache');

/**
 * Finds a free TCP port on the loopback interface.
 * @returns {Promise<number>}
 */
function getFreePort() {
    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.unref();
        server.on('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const address = server.address();
            const port = typeof address === 'object' && address ? address.port : 0;
            server.close(() => resolve(port));
        });
    });
}

/**
 * Creates a data root, optionally seeded with a copy of a user data folder.
 * @param {object} options
 * @param {string} [options.dataRoot] Where to create it. A new temporary folder if omitted. Emptied first if it exists.
 * @param {string} [options.userTemplate] User data folder to copy into `<dataRoot>/default-user`.
 * @returns {string} Path to the data root
 */
export function createDataRoot({ dataRoot, userTemplate } = {}) {
    if (dataRoot) {
        fs.rmSync(dataRoot, { recursive: true, force: true });
        fs.mkdirSync(dataRoot, { recursive: true });
    } else {
        dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'onitavern-test-'));
    }

    if (userTemplate) {
        fs.cpSync(userTemplate, path.join(dataRoot, 'default-user'), { recursive: true });
    }

    return dataRoot;
}

/**
 * @typedef {object} ServerOptions
 * @property {string} dataRoot Data root, see {@link createDataRoot}. A `config.yaml` in it is the server's config.
 * @property {number} [timeoutMs] How long to wait for the server to answer.
 * @property {string} [serverDirectory] Checkout to start `server.js` from. This one if omitted.
 * @property {Record<string, string>} [args] More command-line arguments, by name. They win over the ones the
 * tests always give, such as `listen`.
 * @property {Record<string, string>} [env] More environment variables.
 * @property {string} [origin] Where the arguments make the server listen, when that is not plain HTTP on IPv4:
 * `https://127.0.0.1` or `http://[::1]`.
 */

/**
 * Starts the real server (`server.js`) on a data root and a free port, and waits until it answers.
 * @param {ServerOptions} options
 * @returns {Promise<{ url: string, port: number, stop: () => Promise<void>, readOutput: () => string, takeSchemaIssues: () => string[], hasExited: () => boolean }>}
 * `readOutput` gives what the server has printed so far, and `hasExited` says whether its process has ended.
 */
export async function startServer(options) {
    // Servers in other workers start at the same time, and one of them can take the free port before this server
    // binds it. Then try another port.
    for (let attempt = 1; ; attempt++) {
        const server = await startServerOnPort(options, await getFreePort());
        if (server) {
            return server;
        }
        if (attempt === 3) {
            throw new Error('The server found its port in use three times.');
        }
    }
}

/**
 * @param {ServerOptions} options
 * @param {number} port
 * @returns {Promise<Awaited<ReturnType<typeof startServer>> | null>} Null if the port is in use.
 */
async function startServerOnPort(
    {
        dataRoot,
        timeoutMs = 30_000,
        serverDirectory = REPO_ROOT,
        args: more = {},
        env = {},
        origin = 'http://127.0.0.1',
    },
    port,
) {
    const url = `${origin}:${port}`;
    const named = {
        dataRoot,
        configPath: path.join(dataRoot, 'config.yaml'),
        port: String(port),
        listen: 'false',
        browserLaunchEnabled: 'false',
        ...more,
    };
    const args = ['server.js', ...Object.entries(named).flatMap(([name, value]) => [`--${name}`, value])];

    // Synchronous reporting makes issues available by the time the request returns.
    // Keep them outside the user data tree compared by the contract tests.
    const schemaLog = path.resolve(dataRoot) + '.schema-issues';
    function takeSchemaIssues() {
        if (!fs.existsSync(schemaLog)) return [];
        const issues = fs.readFileSync(schemaLog, 'utf8').trimEnd().split('\n');
        fs.unlinkSync(schemaLog);
        return issues;
    }

    const child = spawn(process.execPath, args, {
        cwd: serverDirectory,
        // UTC, so dates the server writes from the local time do not depend on the machine.
        env: { ...process.env, FORCE_COLOR: '0', TZ: 'UTC', ONITAVERN_TEST_SCHEMA_LOG: schemaLog, ...env },
        stdio: 'pipe',
    });

    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));

    let exited = false;
    const exitPromise = new Promise((resolve) => {
        child.on('exit', () => {
            exited = true;
            resolve(undefined);
        });
    });

    const stop = async () => {
        if (!exited) {
            child.kill('SIGTERM');
            const killTimer = setTimeout(() => child.kill('SIGKILL'), 10_000);
            await exitPromise;
            clearTimeout(killTimer);
        }
        assert.deepEqual(takeSchemaIssues(), [], 'Unexpected request schema issues');
    };

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (/is already in use/.test(output)) {
            await stop();
            return null;
        }
        if (exited) {
            throw new Error(`The server exited before it started.\n${output}`);
        }
        // Until this server says it listens, the port may belong to another one. Once it does, it accepts
        // connections, whatever it then answers: a server that asks for a password has started too.
        if (/is listening on.*IPv[46]/.test(output)) {
            return { url, port, stop, takeSchemaIssues, readOutput: () => output, hasExited: () => exited };
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
    }

    await stop();
    throw new Error(`The server did not answer within ${timeoutMs} ms.\n${output}`);
}

/**
 * A minimal HTTP client for the server API: keeps the session cookie and sends the CSRF token.
 */
export class ApiClient {
    /** @type {string} */
    baseUrl;
    /** @type {string} */
    cookie = '';
    /** @type {string} */
    token = '';

    /**
     * @param {string} baseUrl Server URL
     */
    constructor(baseUrl) {
        this.baseUrl = baseUrl;
    }

    async init() {
        const response = await fetch(`${this.baseUrl}/csrf-token`);
        this.cookie = response.headers
            .getSetCookie()
            .map((x) => x.split(';')[0])
            .join('; ');
        this.token = (await response.json()).token;
        return this;
    }

    /**
     * Sends a GET request.
     * @param {string} endpoint Path and query, such as `/thumbnail?type=avatar&file=Mira.png`
     * @returns {Promise<Response>}
     */
    async get(endpoint) {
        return fetch(`${this.baseUrl}${endpoint}`, { headers: { Cookie: this.cookie } });
    }

    /**
     * Sends a POST request.
     * @param {string} endpoint Path, such as `/api/characters/all`
     * @param {object|FormData} [body] JSON body, or form data
     * @returns {Promise<Response>}
     */
    async post(endpoint, body = {}) {
        const isForm = body instanceof FormData;
        /** @type {Record<string, string>} */
        const headers = { 'X-CSRF-Token': this.token, Cookie: this.cookie };
        if (!isForm) {
            headers['Content-Type'] = 'application/json';
        }
        return fetch(`${this.baseUrl}${endpoint}`, {
            method: 'POST',
            headers,
            body: isForm ? body : JSON.stringify(body),
        });
    }

    /**
     * Sends a POST request and returns the parsed JSON answer. Throws if the status is not 2xx.
     * @param {string} endpoint Path
     * @param {object|FormData} [body] Body
     * @returns {Promise<any>}
     */
    async postJson(endpoint, body = {}) {
        const response = await this.post(endpoint, body);
        if (!response.ok) {
            throw new Error(`${endpoint} answered ${response.status}: ${await response.text()}`);
        }
        const text = await response.text();
        return text ? JSON.parse(text) : null;
    }
}
