/**
 * Every route of the list (`routes.txt`) gets the same few requests on both servers: enough to know that it is
 * there, that it is guarded the same, and that it refuses or accepts the same.
 */
import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, test } from 'vitest';

import { GOLDEN, keepStartupSnapshot } from './util/fixtures.js';
import { usePair } from './util/pair.js';
import { REFERENCE_DIRECTORY } from './util/reference.js';

/**
 * The routes under `/api/`, with `contract` for each part of a path that is a parameter. A route whose last part
 * may be left out is there twice, with and without it.
 */
const ROUTES = fs
    .readFileSync(path.join(import.meta.dirname, 'routes.txt'), 'utf8')
    .split('\n')
    .map((line) => line.split(' '))
    .filter(([method, route]) => method !== 'EVERY' && route?.startsWith('/api/'))
    .flatMap(([method, route]) =>
        [route.replace(/:\w+\??/g, 'contract'), ...(route.endsWith('?') ? [route.replace(/\/:\w+\?$/, '')] : [])].map(
            (path) => ({ method, path }),
        ),
    );

/**
 * @param {RegExp} pattern A pattern with one group
 * @param {string} [file] Name of the only file to read
 * @returns {string[]} What the group holds, wherever the pattern is found in the server code of the reference
 */
function findInReference(pattern, file = '.js') {
    const found = new Set();
    for (const entry of fs.readdirSync(path.join(REFERENCE_DIRECTORY, 'src'), {
        recursive: true,
        withFileTypes: true,
    })) {
        if (entry.isFile() && entry.name.endsWith(file)) {
            const code = fs.readFileSync(path.join(entry.parentPath, entry.name), 'utf8');
            for (const match of code.matchAll(pattern)) {
                match[1].split(',').forEach((name) => found.add(name.split(/[:=]/)[0].trim()));
            }
        }
    }
    found.delete('');
    return [...found].sort();
}

// The names that the routes read in a body and in a query. A request that holds them all goes further into a
// route than an empty one, whatever the route is. They are read in the code of the reference, so they stay the
// same while the working tree changes.
const BODY_NAMES = [
    ...new Set([
        ...findInReference(/\bbody\??\.(\w+)/g),
        ...findInReference(/const \{([^}]+)\} = (?:request|req)\.body/g),
    ]),
].sort();
const QUERY =
    '?' +
    findInReference(/\bquery\??\.(\w+)/g)
        .map((name) => `${name}=contract`)
        .join('&');
// The keys of the providers, and the addresses that are stored with them.
const SECRET_KEYS = findInReference(/^ {4}[A-Z0-9_]+: '(\w+)',$/gm, 'secrets.js').filter((key) => !key.startsWith('_'));

/**
 * @param {any} value
 * @returns {Record<string, any>} A body where every name the routes read has this value
 */
const bodyOf = (value) => Object.fromEntries(BODY_NAMES.map((name) => [name, value]));

/**
 * What a route makes up at random and puts in what it answers or asks of other machines, as it is written in JSON.
 * `given` names the requests below that give the value themselves: nothing is replaced for those.
 * @type {{ routes: RegExp, patterns: RegExp[], given?: string[] }[]}
 */
const RANDOM = [
    // A token for the clean-up, and a hash of each path, which holds the data folder.
    { routes: /^\/api\/data-maid\/report$/, patterns: [/(?<="(token|hash)":")[0-9a-f]{64}/g] },
    // A seed, unless the request gives a number for it.
    {
        routes: /^\/api\/(google\/generate-video|(sd\/pollinations|sd\/together)\/generate)$/,
        patterns: [/(?<="seed":|seed=)\d+/g],
        given: ['numbers'],
    },
    // A seed, whatever the request gives.
    { routes: /^\/api\/speech\/pollinations\/generate$/, patterns: [/(?<="seed":)\d+/g] },
    { routes: /^\/api\/translate\/yandex$/, patterns: [/(?<=ucid=)[0-9a-f]{32}/g] },
    // The answer to HEAD has the length and the hash of a body that did not come, with the time of the sign-in.
    { routes: /^\/api\/users\/me$/, patterns: [] },
];
/** What follows from a body that holds a random value: its length and its hash. */
const OF_THE_BODY = [/(?<="content-length":\[?")\d+/g, /(?<="etag":\[")[^\]]+(?="\])/g];

/**
 * @param {string} route Path of a route
 * @param {string} name Name of the request sent to it
 * @returns {(<T>(value: T) => T) | undefined} Replaces what the route makes up at random in a value
 */
function withoutRandom(route, name) {
    const random = RANDOM.find(({ routes, given }) => routes.test(route) && !given?.includes(name));
    return random
        ? (value) =>
              JSON.parse(
                  [...random.patterns, ...OF_THE_BODY].reduce(
                      (text, pattern) => text.replace(pattern, '0'),
                      JSON.stringify(value),
                  ),
              )
        : undefined;
}

/**
 * Sends a route its requests, each from a visitor of its own: a request that ends the session must not change
 * what the next one answers.
 * @param {ReturnType<typeof usePair>} servers The two servers
 * @param {string} route Path of the route
 * @param {Record<string, import('./util/pair.js').RequestSpec>} requests The requests, by name
 * @returns {Promise<string>} A line with the status of each, and how many requests it made the route send to
 * other machines
 */
async function answersOf(servers, route, requests) {
    const answers = [];
    for (const [name, request] of Object.entries(requests)) {
        const visitor = await servers.open();
        const settle = withoutRandom(route, name);
        const answer = await visitor.same({ ...request, timeoutMs: 5_000, settle });
        const asked = await servers.pair.sameOutbound(settle);
        const status = answer.crashed ? 'crashed' : (answer.failed ?? answer.status);
        answers.push(`${name} ${status}${asked.length > 0 ? ` (asked ${asked.length})` : ''}`);
    }
    return `${Object.values(requests)[0].method} ${route}: ${answers.join(', ')}`;
}

/**
 * Keeps what the candidate answered to each route, and checks it against the list of the repository in a last
 * test: a route that both servers refuse for a reason nobody meant still fails. `npx vitest -u` writes the list.
 * @param {string} file Name of the list
 * @returns {{ lines: string[], check: () => void }} The lines to add to, and what makes the last test
 */
function useAnswers(file) {
    /** @type {string[]} */
    const lines = [];
    const check = () =>
        test('what each route answered is in the list of the repository', async () => {
            await expect(lines.join('\n') + '\n').toMatchFileSnapshot(path.join(import.meta.dirname, file));
        });
    return { lines, check };
}

describe('every route, for the user of an install without accounts', () => {
    const servers = usePair({ userTemplate: GOLDEN });
    const answers = useAnswers('routes-answers.txt');

    beforeAll(async () => {
        servers.pair.eachSide(keepStartupSnapshot);
        // With a key for each provider, a route goes on until it asks the provider.
        const visitor = await servers.open();
        for (const key of SECRET_KEYS) {
            const value = key.endsWith('_url') ? `http://${key}.example/v1` : `secret of ${key}`;
            await visitor.same({ path: '/api/secrets/write', json: { key, value } }, 200);
        }
        await servers.pair.sameData();
    }, 120_000);

    test.for(ROUTES)('$method $path', async ({ method, path: route }) => {
        const request = { method, path: route };
        const requests =
            method === 'POST'
                ? {
                      empty: { ...request, json: {} },
                      texts: { ...request, path: route + QUERY, json: bodyOf('contract') },
                      numbers: { ...request, json: bodyOf(1) },
                      addresses: { ...request, json: bodyOf('http://contract.example/v1') },
                      'no token': { ...request, json: {}, csrf: false },
                  }
                : { plain: request, query: { ...request, path: route + QUERY } };
        answers.lines.push(await answersOf(servers, route, requests));
        if (route === '/api/settings/make-snapshot') {
            // Four successful requests, then one refused. Only the reference may overwrite a copy.
            servers.pair.eachSide(({ name, userDirectory }) => {
                const backups = path.join(userDirectory, 'backups');
                const copies = fs
                    .readdirSync(backups)
                    .filter((file) => /^settings_default-user_\d{8}-\d{6}(-\d+)?\.json$/.test(file));
                if (name === 'candidate') expect(copies).toHaveLength(4);
                else expect(copies.length).toBeGreaterThan(0);
                const settings = fs.readFileSync(path.join(userDirectory, 'settings.json'));
                for (const file of copies) {
                    const copy = path.join(backups, file);
                    expect(fs.readFileSync(copy).equals(settings), file).toBe(true);
                    fs.unlinkSync(copy);
                }
            });
        }
    });
    answers.check();
});

describe('every route, for a visitor who has not signed in', () => {
    const servers = usePair({ userTemplate: GOLDEN, config: { enableUserAccounts: true } });
    const answers = useAnswers('routes-answers-signed-out.txt');

    test.for(ROUTES)('$method $path', async ({ method, path: route }) => {
        const request = { method, path: route, json: method === 'POST' ? {} : undefined };
        answers.lines.push(await answersOf(servers, route, { [method === 'POST' ? 'empty' : 'plain']: request }));
    });
    answers.check();
});
