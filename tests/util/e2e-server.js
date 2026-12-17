/**
 * Starts the server for the Playwright tests, on a data root made for them.
 *
 * Usage: node util/e2e-server.js --port <port> --data-root <dir> [--template <user data folder>]
 *
 * The data root is emptied first. With --template, the user data folder is copied in as `default-user`.
 * The server runs in this process, so Playwright stops it by stopping this script.
 */
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { createDataRoot, REPO_ROOT } from './test-server.js';

const { values } = parseArgs({
    options: {
        port: { type: 'string' },
        'data-root': { type: 'string' },
        template: { type: 'string' },
    },
});

if (!values.port || !values['data-root']) {
    throw new Error('Usage: node util/e2e-server.js --port <port> --data-root <dir> [--template <dir>]');
}

const dataRoot = createDataRoot({
    dataRoot: path.resolve(values['data-root']),
    userTemplate: values.template ? path.resolve(values.template) : undefined,
    // Playwright starts its servers at the same time: one webpack cache each.
    webpackCache: `webpack-${values.port}`,
});

// Dates that the server writes from the local time do not depend on the machine.
process.env.TZ = 'UTC';
process.chdir(REPO_ROOT);
process.argv = [
    process.argv[0],
    path.join(REPO_ROOT, 'server.js'),
    '--dataRoot',
    dataRoot,
    '--configPath',
    path.join(dataRoot, 'config.yaml'),
    '--port',
    values.port,
    '--listen',
    'false',
    '--browserLaunchEnabled',
    'false',
];

await import(pathToFileURL(path.join(REPO_ROOT, 'server.js')).href);
