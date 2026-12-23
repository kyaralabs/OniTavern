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
 */
function getFreePort(): Promise<number> {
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
 */
export function createDataRoot({ dataRoot, userTemplate }: { dataRoot?: string; userTemplate?: string } = {}) {
    if (dataRoot) {
        fs.rmSync(dataRoot, { recursive: true, force: true });
        fs.mkdirSync(dataRoot, { recursive: true });
    } else {
        dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'onitavern-test-'));
    }

    if (userTemplate) {
        const user = path.join(dataRoot, 'default-user');
        fs.cpSync(userTemplate, user, { recursive: true });
        // The golden startup snapshot expects a stats file. Give this returning user a saved
        // copy now that startup no longer creates one. Fresh installs still start without it.
        if (userTemplate === path.join(REPO_ROOT, 'tests', 'fixtures', 'golden-data', 'default-user')) {
            fs.writeFileSync(path.join(user, 'stats.json'), '{"Mira.png":{"user_msg_count":7},"timestamp":1}', {
                flag: 'wx',
            });
        }
    }

    return dataRoot;
}

export interface ServerOptions {
    /** Folder to serve, including its optional config.yaml. */
    dataRoot: string;
    timeoutMs?: number;
    /** Directory containing server.js, which may be the reference checkout. */
    serverDirectory?: string;
    /** Command-line overrides take precedence over the test defaults. */
    args?: Record<string, string>;
    env?: Record<string, string>;
    /** Use this for HTTPS or IPv6. The test server picks the port. */
    origin?: string;
}

interface TestServer {
    url: string;
    port: number;
    stop: () => Promise<void>;
    readOutput: () => string;
    hasExited: () => boolean;
}

/**
 * Starts the real server (`server.js`) on a data root and a free port, and waits until it answers.
 */
export async function startServer(options: ServerOptions): Promise<TestServer> {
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

async function startServerOnPort(
    {
        dataRoot,
        timeoutMs = 30_000,
        serverDirectory = REPO_ROOT,
        args: more = {},
        env = {},
        origin = 'http://127.0.0.1',
    }: ServerOptions,
    port: number,
): Promise<TestServer | null> {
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

    const child = spawn(process.execPath, args, {
        cwd: serverDirectory,
        // UTC, so dates the server writes from the local time do not depend on the machine.
        env: { ...process.env, FORCE_COLOR: '0', TZ: 'UTC', ...env },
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
        // Until this server says it listens, the port may belong to another one. Once it does, it accepts
        // connections, whatever it then answers: a server that asks for a password has started too.
        if (/is listening on.*IPv[46]/.test(output)) {
            return { url, port, stop, readOutput: () => output, hasExited: () => exited };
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
    baseUrl: string;

    cookie = '';

    token = '';

    constructor(baseUrl: string) {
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
     */
    async get(endpoint: string) {
        return fetch(`${this.baseUrl}${endpoint}`, { headers: { Cookie: this.cookie } });
    }

    /**
     * Sends a POST request.
     */
    async post(endpoint: string, body: object = {}) {
        const isForm = body instanceof FormData;

        const headers: Record<string, string> = { 'X-CSRF-Token': this.token, Cookie: this.cookie };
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
     */
    async postJson<T = unknown>(endpoint: string, body: object = {}): Promise<T> {
        const response = await this.post(endpoint, body);
        if (!response.ok) {
            throw new Error(`${endpoint} answered ${response.status}: ${await response.text()}`);
        }
        const text = await response.text();
        return (text ? JSON.parse(text) : null) as T;
    }
}
