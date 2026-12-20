/**
 * Prints every route the server answers, one a line: the method, the full path, then the middleware a request
 * passes on its way to the handler, in order. The first line gives the middleware that every request passes.
 * `routes.txt` holds what this prints, and `tests/unit/route-manifest.test.js` compares the two.
 *
 * Nothing is read from the text of the source files. The script loads the server as `server.js` does, on a data
 * folder of its own, takes the app at the moment the server would start to listen, and reads the routes the app
 * holds. A route registered through a helper is listed like any other, and so is the order of the mounts.
 *
 * Usage: node tests/contract/print-routes.js [--write | --hono-mounts]
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { inspectRoutes } from 'hono/dev';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const MANIFEST_PATH = path.join(import.meta.dirname, 'routes.txt');

/**
 * @param {import('../../src/routing.ts').Router} app
 * @returns {string} The manifest
 */
function readManifest(app) {
    /** @type {{ path: string, name: string }[]} */
    const middleware = [];
    /** @type {Map<string, string[]>} */
    const found = new Map();
    for (const [index, { method, path, name, isMiddleware }] of inspectRoutes(app).entries()) {
        // OPTIONS is generated from the methods at each mount.
        if (method === 'OPTIONS') continue;
        if (method === 'ALL' && isMiddleware) {
            middleware.push({ path, name });
            continue;
        }
        const key = method + ' ' + path;
        const passed = middleware
            .filter((m) => (m.path.endsWith('/*') ? path.startsWith(m.path.slice(0, -1)) : m.path === path))
            .map((m) => m.name);
        // A router's root is written with its slash in the requests recorded against the reference.
        const root = path !== '/' && path === app.routes[index].basePath;
        const chain = found.get(key) ?? [method, root ? path + '/' : path, ...passed];
        chain.push(name);
        found.set(key, chain);
    }

    // Every handler but the last is middleware. Hono also answers HEAD for each GET.
    const routes = [...found.values()].flatMap((chain) => {
        const words = chain.slice(0, -1);
        return words[0] === 'GET' ? [words, ['HEAD', ...words.slice(1)]] : [words];
    });
    // What every route passes is said once, not on each line.
    let shared = 0;
    while (routes.every((words) => words.length > 2 + shared && words[2 + shared] === routes[0][2 + shared])) {
        shared++;
    }
    const lines = routes.map((words) => words.toSpliced(2, shared).join(' ')).sort();
    return [`EVERY ${routes[0].slice(2, 2 + shared).join(' ')}`, ...new Set(lines)].join('\n') + '\n';
}

// The server reads the command line and its config when it loads, and writes to its data folder as it starts.
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'onitavern-routes-'));
process.on('exit', () => fs.rmSync(dataRoot, { recursive: true, force: true }));
const write = process.argv.includes('--write');
const mountsOnly = process.argv.includes('--hono-mounts');
process.argv = [process.argv[0], path.join(REPO_ROOT, 'server.js'), '--dataRoot', dataRoot];
process.argv.push('--configPath', path.join(dataRoot, 'config.yaml'), '--browserLaunchEnabled', 'false');

// The server hands its app to a listener when everything is registered. Take the app there, and do not listen.
net.Server.prototype.listen = function () {
    void import('../../src/server-main.js').then(({ app }) => {
        if (mountsOnly) {
            const mounts = new Set(app.routes.map((route) => route.basePath).filter((prefix) => prefix !== '/'));
            fs.writeSync(1, [...mounts].sort().join('\n'));
        } else if (write) {
            fs.writeFileSync(MANIFEST_PATH, readManifest(app));
        } else {
            fs.writeSync(1, readManifest(app));
        }
        process.exit(0);
    });
    return this;
};

// What the server prints as it starts is not part of the list.
console.log = console.info = console.warn = () => {};
await import('../../server.js');
