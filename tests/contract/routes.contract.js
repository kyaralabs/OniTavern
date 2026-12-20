/**
 * Every route of the list (`routes.txt`) gets the same few requests on both servers: enough to know that it is
 * there, that it is guarded the same, and that it refuses or accepts the same.
 */
import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, test } from 'vitest';

import { RETIRED_SECRET_KEYS } from './accepted-differences.js';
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
const SECRET_KEYS = findInReference(/^ {4}[A-Z0-9_]+: '(\w+)',$/gm, 'secrets.js').filter(
    (key) => !key.startsWith('_') && !RETIRED_SECRET_KEYS.includes(key),
);

/**
 * @param {any} value
 * @returns {Record<string, any>} A body where every name the routes read has this value
 */
const bodyOf = (value) => Object.fromEntries(BODY_NAMES.map((name) => [name, value]));

/**
 * What a route makes up at random and puts in what it answers or asks of other machines, as it is written in JSON.
 * @type {{ routes: RegExp, patterns: RegExp[] }[]}
 */
const RANDOM = [
    // A token for the clean-up, and a hash of each path, which holds the data folder.
    { routes: /^\/api\/data-maid\/report$/, patterns: [/(?<="(token|hash)":")[0-9a-f]{64}/g] },
    // The answer to HEAD has the length and the hash of a body that did not come, with the time of the sign-in.
    { routes: /^\/api\/users\/me$/, patterns: [] },
];
/** What follows from a body that holds a random value: its length and its hash. */
const OF_THE_BODY = [/(?<="content-length":\[?")\d+/g, /(?<="etag":\[")[^\]]+(?="\])/g];

/**
 * @param {string} route Path of a route
 * @returns {(<T>(value: T) => T) | undefined} Replaces what the route makes up at random in a value
 */
function withoutRandom(route) {
    const random = RANDOM.find(({ routes }) => routes.test(route));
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

// Provider calls the reference made with malformed input, before request validation.
const providerCalls = new Map([
    [
        'in POST /api/google/generate-image addresses',
        'POST http://contract.example/v1/v1beta/models/http://contract.example/v1:predict',
    ],
    [
        'in POST /api/google/generate-native-tts empty',
        'POST https://generativelanguage.googleapis.com/v1beta/models/undefined:generateContent',
    ],
    ['in POST /api/openai/custom/generate-voice addresses', 'POST http://contract.example/v1'],
    ['in POST /api/openai/generate-voice empty', 'POST https://api.openai.com/v1/audio/speech'],
    ['in POST /api/openai/generate-voice texts', 'POST https://api.openai.com/v1/audio/speech'],
    ['in POST /api/openai/generate-voice numbers', 'POST https://api.openai.com/v1/audio/speech'],
    ['in POST /api/openai/generate-voice addresses', 'POST https://api.openai.com/v1/audio/speech'],
    [
        'in POST /api/openai/siliconflow/models/embedding numbers',
        'GET https://api.siliconflow.com/v1/models?type=text&sub_type=embedding',
    ],
    ['in POST /api/openrouter/image/generate numbers', 'POST https://openrouter.ai/api/v1/chat/completions'],
    ['in POST /api/openrouter/models/providers empty', 'GET https://openrouter.ai/api/v1/models/undefined/endpoints'],
    ['in POST /api/speech/elevenlabs/history-audio numbers', 'GET https://api.elevenlabs.io/v1/history/1/audio'],
    ['in POST /api/speech/elevenlabs/synthesize texts', 'POST https://api.elevenlabs.io/v1/text-to-speech/contract'],
    ['in POST /api/speech/elevenlabs/synthesize numbers', 'POST https://api.elevenlabs.io/v1/text-to-speech/1'],
    [
        'in POST /api/speech/elevenlabs/synthesize addresses',
        'POST https://api.elevenlabs.io/v1/text-to-speech/http://contract.example/v1',
    ],
    ['in POST /api/speech/elevenlabs/voices/add texts', 'POST https://api.elevenlabs.io/v1/voices/add'],
    ['in POST /api/speech/elevenlabs/voices/add addresses', 'POST https://api.elevenlabs.io/v1/voices/add'],
]);

// The data comparison tracks files. These malformed reads also created empty folders.
const createdFolders = new Map([
    ['in POST /api/chats/get empty', 'chats/undefined'],
    ['in POST /api/chats/get numbers', 'chats/1'],
    ['in POST /api/images/list addresses', 'user/images/httpcontract.examplev1'],
]);

// The same probe may be refused before validation when signed out.
/** @type {Map<string, string>} */
const refusals = new Map();
for (const line of fs
    .readFileSync(path.join(import.meta.dirname, 'routes-schema-issues.txt'), 'utf8')
    .trimEnd()
    .split('\n')) {
    const [suite, method, route, probe, ...detail] = line.split(' ');
    const key = [suite, method, route, probe].join(' ');
    if (refusals.has(key) || !detail.length) throw new Error('Invalid refusal: ' + line);
    refusals.set(key, detail.join(' '));
}

/**
 * The reference ignores the numeric password on a passwordless account and resets
 * settings again. Give it something distinct to replace after the preceding reset.
 * @param {ReturnType<typeof usePair>} servers
 */
function probeSettingsReset(servers) {
    const { reference, candidate } = servers.pair;
    const log = path.join(reference.userDirectory, 'content.log');
    const before = fs.readFileSync(log, 'utf8');
    const settings = path.join(reference.userDirectory, 'settings.json');
    const defaults = fs.readFileSync(settings, 'utf8');
    const marker = '{"keep":true}';
    servers.pair.eachSide((side) => fs.writeFileSync(path.join(side.userDirectory, 'settings.json'), marker));
    return () => {
        expect(fs.readFileSync(settings, 'utf8')).toBe(defaults);
        expect(fs.readFileSync(log, 'utf8')).toBe(before + '\nsettings.json');
        expect(fs.readFileSync(path.join(candidate.userDirectory, 'content.log'), 'utf8')).toBe(before);
        const kept = path.join(candidate.userDirectory, 'settings.json');
        expect(fs.readFileSync(kept, 'utf8')).toBe(marker);
        fs.writeFileSync(kept, defaults);
        fs.writeFileSync(log, before);
    };
}

/**
 * Sends a route its requests, each from a visitor of its own: a request that ends the session must not change
 * what the next one answers.
 * @param {ReturnType<typeof usePair>} servers The two servers
 * @param {'in' | 'out'} suite Sign-in state
 * @param {string} route Path of the route
 * @param {Record<string, import('./util/pair.js').RequestSpec>} requests The requests, by name
 * @returns {Promise<string>} A line with the status of each, and how many requests it made the route send to
 * other machines
 */
async function answersOf(servers, suite, route, requests) {
    const answers = [];
    for (const [name, request] of Object.entries(requests)) {
        const visitor = await servers.open();
        const settle = withoutRandom(route);
        const key = [suite, request.method, route, name].join(' ');
        const schemaIssue = refusals.get(key);
        refusals.delete(key);
        const checkReset =
            key === 'in POST /api/users/reset-settings numbers' ? probeSettingsReset(servers) : undefined;
        // The workflow reads in the reference depended on the earlier malformed saves.
        // Recreate just their files for those two probes, then remove them again.
        const workflow =
            key === 'in POST /api/sd/comfy/workflow empty'
                ? { path: 'user/workflows/undefined', text: '' }
                : key === 'in POST /api/sd/comfy/workflow numbers'
                  ? { path: 'user/workflows/1', text: '1' }
                  : undefined;
        if (workflow)
            fs.writeFileSync(path.join(servers.pair.reference.userDirectory, workflow.path), workflow.text, {
                flag: 'wx',
            });
        const answer = await visitor.same({
            ...request,
            timeoutMs: 5_000,
            settle,
            schemaIssue,
        });
        checkReset?.();
        if (workflow) {
            expect(answer.raw.body.toString()).toBe(JSON.stringify(workflow.text));
            servers.pair.expectReferenceFile(workflow.path, workflow.text);
        }
        if (suite === 'in' && route === '/api/groups/create' && ['texts', 'numbers', 'addresses'].includes(name)) {
            const created = JSON.parse(answer.raw.body.toString());
            expect(created).toMatchObject({
                id: expect.stringMatching(/^\d+$/),
                members: request.json.members,
                chats: request.json.chats,
            });
            servers.pair.expectReferenceFile('groups/' + created.id + '.json', JSON.stringify(created, null, 4));
        }
        if (suite === 'in' && route === '/api/groups/edit' && ['texts', 'numbers'].includes(name)) {
            servers.pair.expectReferenceFile(
                'groups/' + request.json.id + '.json',
                JSON.stringify(request.json, null, 4),
            );
        }
        const directory = createdFolders.get(key);
        if (directory) {
            const original = path.join(servers.pair.reference.userDirectory, directory);
            expect(fs.readdirSync(original)).toEqual([]);
            expect(fs.existsSync(path.join(servers.pair.candidate.userDirectory, directory))).toBe(false);
            fs.rmdirSync(original);
        }
        if (key === 'in POST /api/sd/comfy/save-workflow empty')
            servers.pair.expectReferenceFile('user/workflows/undefined', '');
        if (key === 'in POST /api/sd/comfy/save-workflow numbers')
            servers.pair.expectReferenceFile('user/workflows/1', '1');
        const call = providerCalls.get(key);
        const asked = call ? await servers.pair.expectReferenceOutbound(call) : await servers.pair.sameOutbound(settle);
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
        test(`the results match ${file}`, async () => {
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
        answers.lines.push(await answersOf(servers, 'in', route, requests));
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
        answers.lines.push(
            await answersOf(servers, 'out', route, { [method === 'POST' ? 'empty' : 'plain']: request }),
        );
    });
    answers.check();
});

test('every expected refusal names a probe', () => expect([...refusals.keys()]).toEqual([]));
