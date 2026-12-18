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

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const MANIFEST_PATH = path.join(import.meta.dirname, 'routes.txt');
const honoMounts = new Set();

/**
 * The path a router or a handler is mounted at, from the expression Express 4 made of it.
 * @param {RegExp} regexp `regexp` of a layer added with `use(path, handler)`
 * @returns {string} The path, without a trailing slash: empty for the root
 */
function mountPath(regexp) {
    const mountPath = regexp.source
        .replace(/^\^/, '')
        .replace(/\\\/\?\(\?=\\\/\|\$\)$/, '')
        .replaceAll('\\/', '/')
        .replaceAll('(.*)', '*');
    if (/[\\^$?()[\]|+]/.test(mountPath)) {
        throw new Error(`Cannot read the mount path of ${regexp}`);
    }
    return mountPath;
}

/**
 * @param {any[]} stack Layers of an Express app or router
 * @param {string} prefix Path the stack is mounted at
 * @param {string[]} passed Middleware a request has passed when it reaches the stack
 * @returns {string[][]} The words of a line for each route
 */
function readStack(stack, prefix, passed) {
    const lines = [];
    passed = [...passed];
    for (const layer of stack) {
        if (layer.route) {
            const ofRoute = layer.route.stack.slice(0, -1).map((/** @type {any} */ x) => x.name);
            const methods = Object.keys(layer.route.methods);
            // Express answers a HEAD request with the GET route when the route has no HEAD handler of its own.
            if (methods.includes('get') && !methods.includes('head')) {
                methods.push('head');
            }
            for (const method of methods) {
                lines.push([method.toUpperCase(), prefix + layer.route.path, ...passed, ...ofRoute]);
            }
        } else if (layer.name === 'router') {
            lines.push(...readStack(layer.handle.stack, prefix + mountPath(layer.regexp), passed));
        } else if (layer.handle.router) {
            const mountedAt = prefix + mountPath(layer.regexp);
            honoMounts.add(mountedAt);
            lines.push(...readRouter(layer.handle.router.routes, mountedAt, passed));
        } else if (mountPath(layer.regexp) === '') {
            // Middleware of the whole app or router: every route after it passes it.
            passed.push(layer.name);
        } else {
            // A handler mounted on a path answers every method.
            lines.push(['ALL', prefix + mountPath(layer.regexp), ...passed]);
        }
    }
    return lines;
}

/**
 * @param {{ method: string, path: string, handler: Function }[]} routes What a router of Hono holds: an entry for
 * each handler, and the handlers of one route follow each other
 * @param {string} prefix Path the router is mounted at
 * @param {string[]} passed Middleware a request has passed when it reaches the router
 * @returns {string[][]} The words of a line for each route
 */
function readRouter(routes, prefix, passed) {
    /** @type {Map<string, { method: string, path: string, passed: string[], handlers: string[] }>} */
    const found = new Map();
    for (const { method, path, handler } of routes) {
        if (method === 'ALL' && path === '/*') {
            // Middleware of the whole router: every route after it passes it.
            passed = [...passed, handler.name];
            continue;
        }
        if (method === 'ALL') {
            throw new Error(`Cannot read ${method} ${path}: the list has no words yet for middleware on a path`);
        }
        const key = `${method} ${path}`;
        const route = found.get(key) ?? { method, path: prefix + path, passed, handlers: [] };
        route.handlers.push(handler.name);
        found.set(key, route);
    }
    return [...found.values()].flatMap(({ method, path, passed, handlers }) =>
        // Hono answers a HEAD request with the GET route, as Express does. Every handler of a route but the last
        // is middleware of the route.
        (method === 'GET' ? ['GET', 'HEAD'] : [method]).map((method) => [
            method,
            path,
            ...passed,
            ...handlers.slice(0, -1),
        ]),
    );
}

/**
 * @param {any} app The Express app of the server
 * @returns {string} The manifest
 */
function readManifest(app) {
    const routes = readStack(app._router.stack, '', []);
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
    const manifest = readManifest(this.listeners('request')[0]);
    if (mountsOnly) {
        fs.writeSync(1, [...honoMounts].sort().join('\n'));
    } else if (write) {
        fs.writeFileSync(MANIFEST_PATH, manifest);
    } else {
        fs.writeSync(1, manifest);
    }
    process.exit(0);
};

// What the server prints as it starts is not part of the list.
console.log = console.info = console.warn = () => {};
await import('../../server.js');
