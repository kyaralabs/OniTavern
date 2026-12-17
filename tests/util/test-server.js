import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * Webpack caches the compiled frontend libraries in `<dataRoot>/_webpack`. Test servers link that folder to one
 * that outlives the data root, so only the first start compiles them (about 30 seconds instead of 1).
 * Servers that may start at the same time must use different folders.
 */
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
 * @param {string} [options.webpackCache] Name of the webpack cache folder to link, under tests/.cache.
 * @param {boolean} [options.copyWebpackCache] Copy the webpack cache folder instead of linking it, for a server
 * that starts at the same time as others. The copy is not kept.
 * @returns {string} Path to the data root
 */
export function createDataRoot({ dataRoot, userTemplate, webpackCache = 'webpack', copyWebpackCache = false } = {}) {
    if (dataRoot) {
        fs.rmSync(dataRoot, { recursive: true, force: true });
        fs.mkdirSync(dataRoot, { recursive: true });
    } else {
        dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'onitavern-test-'));
    }

    const cache = path.join(CACHE_ROOT, webpackCache);
    fs.mkdirSync(cache, { recursive: true });
    if (copyWebpackCache) {
        fs.cpSync(cache, path.join(dataRoot, '_webpack'), { recursive: true });
    } else {
        fs.symlinkSync(cache, path.join(dataRoot, '_webpack'), 'junction');
    }

    if (userTemplate) {
        fs.cpSync(userTemplate, path.join(dataRoot, 'default-user'), { recursive: true });
    }

    return dataRoot;
}

/**
 * Starts the real server (`server.js`) on a data root and a free port, and waits until it answers.
 * @param {object} options
 * @param {string} options.dataRoot Data root, see {@link createDataRoot}
 * @param {number} [options.timeoutMs] How long to wait for the server to answer.
 * @returns {Promise<{ url: string, stop: () => Promise<void> }>}
 */
export async function startServer({ dataRoot, timeoutMs = 120_000 }) {
    // Servers in other workers start at the same time, and one of them can take the free port before this server
    // binds it. Then try another port.
    for (let attempt = 1; ; attempt++) {
        const server = await startServerOnPort(dataRoot, await getFreePort(), timeoutMs);
        if (server) {
            return server;
        }
        if (attempt === 3) {
            throw new Error('The server found its port in use three times.');
        }
    }
}

/**
 * @param {string} dataRoot
 * @param {number} port
 * @param {number} timeoutMs
 * @returns {Promise<{ url: string, stop: () => Promise<void> } | null>} Null if the port is in use.
 */
async function startServerOnPort(dataRoot, port, timeoutMs) {
    const url = `http://127.0.0.1:${port}`;
    const configPath = path.join(dataRoot, 'config.yaml');
    const args = [
        'server.js',
        '--dataRoot',
        dataRoot,
        '--configPath',
        configPath,
        '--port',
        String(port),
        '--listen',
        'false',
        '--browserLaunchEnabled',
        'false',
    ];

    const child = spawn(process.execPath, args, {
        cwd: REPO_ROOT,
        // UTC, so dates the server writes from the local time do not depend on the machine.
        env: { ...process.env, FORCE_COLOR: '0', TZ: 'UTC' },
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
        // Until this server says it listens on IPv4, the port may belong to another one.
        if (/listening on.*IPv4/.test(output)) {
            try {
                const response = await fetch(`${url}/version`);
                if (response.ok) {
                    return { url, stop };
                }
            } catch {
                // Not answering yet
            }
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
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
