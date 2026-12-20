/**
 * Who gets in: accounts and their sessions, single sign-on headers, the password of basic authentication, the
 * whitelists of addresses and of host names, and a server with the CSRF check turned off.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';

import { usePair } from './util/pair.js';

/** Arguments that make the server one that other machines may reach, but listening on this one only. */
const LISTEN = { listen: 'true', listenAddressIPv4: '127.0.0.1' };

/** An account for the tests that need more than one, or one with a password. */
const ANN = { handle: 'ann', name: 'Ann', password: 'pass:word' };

/**
 * @param {string} user User name
 * @param {string} password Password
 * @returns {Record<string, string>} The header of basic authentication
 */
const basic = (user, password) => ({ authorization: `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}` });

/** A body that no server can read. One that passes the checks answers 400 to it. */
const UNSOUND = { body: '{"a":', headers: { 'content-type': 'application/json' } };

describe('accounts', () => {
    const servers = usePair({ config: { enableUserAccounts: true } });

    test('the only account, which has no password, is signed in by the login page', async () => {
        const visitor = await servers.open();
        await visitor.same({ path: '/' }, 302);
        await visitor.same({ path: '/api/users/me' }, 403);
        await visitor.same({ path: '/login?noauto=true' }, 200);
        const login = await visitor.same({ path: '/login' }, 302);
        expect(login.headers['set-cookie']).toHaveLength(2);
        await visitor.same({ path: '/' }, 200);
        // Someone who is signed in still gets the login page.
        await visitor.same({ path: '/login' }, 200);
        await visitor.same({ path: '/api/users/me' }, 200);

        // With a second account, nobody is signed in without asking.
        await visitor.same({ path: '/api/users/create', json: ANN }, 200);
        await visitor.same({ path: '/api/users/create', json: ANN }, 409);
        await visitor.same({ path: '/api/users/logout', json: {} }, 204);
        await visitor.same({ path: '/api/users/me' }, 403);
        await visitor.same({ path: '/login' }, 200);
    });

    test('a visitor who is not signed in', async () => {
        const visitor = await servers.open();
        await visitor.same({ path: '/' }, 302);
        await visitor.same({ path: '/?x=1&y=2' }, 302);
        await visitor.same({ path: '/login' }, 200);
        await visitor.same({ path: '/script.js' }, 200);
        await visitor.same({ path: '/version' }, 403);
        await visitor.same({ path: '/api/settings/get', json: {} }, 403);
        await visitor.same({ method: 'POST', path: '/api/ping' }, 403);
        await visitor.same({ path: '/characters/Seraphina.png' }, 403);
        await visitor.same({ path: '/thumbnail?type=avatar&file=Seraphina.png' }, 403);
        await visitor.same({ path: '/api/users/me' }, 403);
        await visitor.same({ path: '/api/users/logout', json: {} }, 403);
        await visitor.same({ path: '/api/users/get', json: {} }, 403);
        await visitor.same({ path: '/api/no-such-route', json: {} }, 403);
        await visitor.same({ path: '/no-such-file' }, 403);
    });

    test('the list of accounts, and a sign-in', async () => {
        const visitor = await servers.open();
        const list = await visitor.same({ path: '/api/users/list', json: {} }, 200);
        expect(list.json).toHaveLength(2);

        await visitor.same(
            { path: '/api/users/login', json: {}, schemaIssue: 'POST /api/users/login body.handle invalid_type' },
            400,
        );
        await visitor.same({ path: '/api/users/login', json: { handle: 'nobody', password: 'x' } }, 403);
        await visitor.same({ path: '/api/users/login', json: { handle: 'ann', password: 'wrong' } }, 403);
        // A sign-in without the password of an account that has one is an error, not a refusal.
        await visitor.same({ path: '/api/users/login', json: { handle: 'ann' } }, 500);

        const login = await visitor.same(
            { path: '/api/users/login', json: ANN, schemaIssue: 'POST /api/users/login body unrecognized_keys' },
            200,
        );
        expect(login.headers['set-cookie']).toHaveLength(2);

        await visitor.same({ path: '/' }, 200);
        await visitor.same({ path: '/version' }, 200);
        await visitor.same({ path: '/api/users/me' }, 200);
        await visitor.same({ path: '/api/settings/get', json: {} }, 200);
        await visitor.same({ method: 'POST', path: '/api/ping?extend=1' }, 204);

        await visitor.same({ path: '/api/users/logout', json: {} }, 204);
        await visitor.same({ path: '/api/users/me' }, 403);
        await visitor.same({ path: '/' }, 302);
    });

    test('what only an administrator may do', async () => {
        const admin = await servers.open();
        await admin.same({ path: '/api/users/login', json: { handle: 'default-user' } }, 200);
        await admin.same({ path: '/api/users/get', json: {} }, 200);
        await admin.same({ path: '/api/users/slugify', json: { text: 'Bob  Ünder' } }, 200);

        const ann = await servers.open();
        await ann.same(
            { path: '/api/users/login', json: ANN, schemaIssue: 'POST /api/users/login body unrecognized_keys' },
            200,
        );
        await ann.same({ path: '/api/users/get', json: {} }, 403);
        await ann.same({ path: '/api/users/create', json: { handle: 'eve', name: 'Eve' } }, 403);
        await ann.same({ path: '/api/settings/get', json: {} }, 200);

        // A session ends when its account is turned off.
        await admin.same({ path: '/api/users/disable', json: { handle: 'ann' } }, 204);
        await ann.same({ path: '/api/users/me' }, 403);
        await ann.same(
            { path: '/api/users/login', json: ANN, schemaIssue: 'POST /api/users/login body unrecognized_keys' },
            403,
        );
        await admin.same({ path: '/api/users/enable', json: { handle: 'ann' } }, 204);
    });

    test('a forgotten password', async () => {
        const visitor = await servers.open();
        await visitor.same({ path: '/api/users/recover-step1', json: { handle: 'nobody' } }, 404);
        await visitor.same({ path: '/api/users/recover-step1', json: { handle: 'ann' } }, 204);
        await visitor.same(
            {
                path: '/api/users/recover-step2',
                json: { handle: 'ann', code: '0000' },
                schemaIssue: 'POST /api/users/recover-step2 body.newPassword invalid_type',
            },
            403,
        );
        // Each server printed a code of its own.
        await visitor.same((side) => {
            const code = /recovery code is: (\d+)/.exec(side.server.readOutput())?.[1];
            return { path: '/api/users/recover-step2', json: { handle: 'ann', code, newPassword: 'new' } };
        }, 204);
        await visitor.same({ path: '/api/users/login', json: { handle: 'ann', password: 'new' } }, 200);
    });

    // Last: after it, the server refuses every sign-in from this address for a while.
    test('too many wrong passwords', async () => {
        const visitor = await servers.open();
        for (let attempt = 1; attempt <= 5; attempt++) {
            await visitor.same({ path: '/api/users/login', json: { handle: 'ann', password: 'wrong' } }, 403);
        }
        await visitor.same({ path: '/api/users/login', json: { handle: 'ann', password: 'wrong' } }, 429);
        await visitor.same({ path: '/api/users/login', json: { handle: 'ann', password: 'new' } }, 429);
    });
});

describe('accounts whose names are not shown', () => {
    const servers = usePair({ config: { enableUserAccounts: true, enableDiscreetLogin: true } });

    test('the list of accounts', async () => {
        const visitor = await servers.open();
        await visitor.same({ path: '/api/users/list', json: {} }, 204);
        await visitor.same({ path: '/login?noauto=true' }, 200);
    });
});

describe('accounts behind a proxy that signs users in', () => {
    const servers = usePair({ config: { enableUserAccounts: true, sso: { autheliaAuth: true, authentikAuth: true } } });

    test('a second account, so that nobody is signed in without asking', async () => {
        const visitor = await servers.open();
        await visitor.same({ path: '/login' }, 302);
        await visitor.same({ path: '/api/users/create', json: ANN }, 200);
    });

    test.for([
        [{ 'remote-user': 'ann' }, 200],
        [{ 'Remote-User': 'ANN' }, 200],
        [{ 'remote-user': 'nobody' }, 302],
        [{ 'remote-user': '' }, 302],
        [{ 'x-authentik-username': 'ann' }, 200],
        [{ 'x-authentik-username': 'nobody' }, 302],
        [{ 'remote-user': 'nobody', 'x-authentik-username': 'ann' }, 200],
        [{ 'remote-user': 'ann', 'x-authentik-username': 'default-user' }, 200],
    ])('the app page, after the login page was asked for with %o', async ([headers, status]) => {
        const visitor = await servers.open();
        await visitor.same({ path: '/login', headers: /** @type {Record<string, string>} */ (headers) });
        await visitor.same({ path: '/' }, Number(status));
        await visitor.same({ path: '/api/users/me' });
    });

    test('the headers of a request that the proxy says it passes on', async () => {
        const visitor = await servers.open();
        await visitor.same({ path: '/login', headers: { 'remote-user': 'ann', 'x-forwarded-for': '203.0.113.7' } });
        await visitor.same({ path: '/api/users/me' });
        await visitor.same({ path: '/login', headers: { 'remote-user': 'ann', 'x-real-ip': '203.0.113.7' } });
        await visitor.same({ path: '/api/users/me' });
    });
});

describe('the password of basic authentication', () => {
    const servers = usePair({
        args: { ...LISTEN, basicAuthMode: 'true' },
        config: { basicAuthUser: { username: 'host', password: 'se:cret' } },
    });

    test('with and without the password', async () => {
        const visitor = servers.visitor();
        await visitor.same({ path: '/' }, 401);
        await visitor.same({ path: '/script.js' }, 401);
        await visitor.same({ path: '/csrf-token' }, 401);
        await visitor.same({ path: '/api/settings/get', json: {} }, 401);
        await visitor.same({ method: 'OPTIONS', path: '/' }, 204);
        await visitor.same({ path: '/', headers: { authorization: 'Bearer abc' } }, 401);
        await visitor.same({ path: '/', headers: { authorization: 'Basic' } }, 401);
        await visitor.same({ path: '/', headers: { authorization: 'basic aG9zdDpzZTpjcmV0' } }, 401);

        await visitor.same({ path: '/', headers: basic('host', 'se:cret') }, 200);
        await visitor.same({ path: '/csrf-token', headers: basic('host', 'se:cret') }, 200);
        await visitor.same({ path: '/api/settings/get', json: {}, headers: basic('host', 'se:cret') }, 200);
        // A session does not stand in for the password.
        const refused = await visitor.same({ path: '/api/settings/get', json: {} }, 401);
        // The body of a visitor without the password is not read: one that cannot be read changes nothing.
        expect((await visitor.same({ path: '/api/settings/get', ...UNSOUND }, 401)).body).toEqual(refused.body);
    });

    test('the access log of a server that other machines may reach', async () => {
        await servers
            .visitor()
            .same({ path: '/', headers: { ...basic('host', 'se:cret'), 'user-agent': 'A browser' } }, 200);
        /** @type {(side: { dataRoot: string }) => string} The log, without the time of each line */
        const readLog = (side) => {
            try {
                return fs.readFileSync(path.join(side.dataRoot, 'access.log'), 'utf8').replace(/^\S+ /gm, '<time> ');
            } catch {
                return '';
            }
        };
        // A server answers before the line is in the file. One line: the first request of this address, which
        // named no browser.
        const line = '<time> 127.0.0.1 undefined\n';
        const { candidate, reference } = servers.pair;
        await expect.poll(() => [readLog(candidate), readLog(reference)]).toEqual([line, line]);
    });

    // Last: after it, the server refuses every password from this address for a while.
    test('too many wrong passwords', async () => {
        const visitor = servers.visitor();
        for (let attempt = 1; attempt <= 5; attempt++) {
            await visitor.same({ path: '/', headers: basic('host', 'wrong') }, 401);
        }
        await visitor.same({ path: '/', headers: basic('host', 'wrong') }, 429);
        await visitor.same({ path: '/', headers: basic('host', 'se:cret') }, 429);
        await visitor.same({ path: '/' }, 401);
    });
});

describe('the password of an account as basic authentication', () => {
    const servers = usePair({
        args: { ...LISTEN, basicAuthMode: 'true' },
        config: { enableUserAccounts: true, perUserBasicAuth: true },
    });

    test('an account without a password does not get in', async () => {
        const visitor = servers.visitor();
        await visitor.same({ path: '/' }, 401);
        await visitor.same({ path: '/', headers: basic('default-user', '') }, 401);
        await visitor.same({ path: '/', headers: basic('user', 'password') }, 401);
    });
});

describe('a whitelist of addresses that holds this machine', () => {
    const servers = usePair({ config: { whitelistMode: true, whitelist: ['127.0.0.1', '10.0.0.0/8'] } });

    test.for([
        [{}, 200],
        [{ 'x-forwarded-for': '10.1.2.3' }, 200],
        [{ 'x-forwarded-for': '203.0.113.7' }, 403],
        [{ 'x-forwarded-for': '203.0.113.7, 10.1.2.3' }, 403],
        [{ 'x-forwarded-for': '10.1.2.3, 203.0.113.7' }, 200],
        [{ 'x-real-ip': '203.0.113.7' }, 403],
        [{ 'x-real-ip': '10.1.2.3', 'x-forwarded-for': '203.0.113.7' }, 200],
        [{ 'cf-connecting-ip': '203.0.113.7' }, 200],
        // An address that is not one is an error, not a refusal.
        [{ 'x-forwarded-for': 'not an address' }, 500],
    ])('a request with %o', async ([headers, status]) => {
        const visitor = servers.visitor();
        const forwarded = /** @type {Record<string, string>} */ (headers);
        await visitor.same({ path: '/', headers: forwarded }, Number(status));
        await visitor.same({ path: '/favicon.ico', headers: forwarded }, Number(status));
    });
});

describe('a whitelist of addresses that does not hold this machine', () => {
    const servers = usePair({
        // Two entries: the server fills a list that is shorter than the default one with the entries of the default.
        config: { whitelistMode: true, whitelist: ['10.0.0.0/8', '192.168.0.0/16'], enableForwardedWhitelist: false },
    });

    test('every request is refused', async () => {
        const visitor = servers.visitor();
        await visitor.same({ path: '/' }, 403);
        await visitor.same({ path: '/favicon.ico' }, 403);
        await visitor.same({ path: '/csrf-token' }, 403);
        await visitor.same({ path: '/', headers: { 'x-forwarded-for': '10.1.2.3' } }, 403);
        await visitor.same({ method: 'OPTIONS', path: '/' }, 204);
        // Before its body is read.
        const refused = await visitor.same({ path: '/api/settings/get', json: {} }, 403);
        expect((await visitor.same({ path: '/api/settings/get', ...UNSOUND }, 403)).body).toEqual(refused.body);
    });
});

describe('no whitelist of addresses', () => {
    const servers = usePair({ config: { whitelistMode: false } });

    test('a request passed on for any address', async () => {
        await servers.visitor().same({ path: '/', headers: { 'x-forwarded-for': '203.0.113.7' } }, 200);
    });
});

describe('a whitelist of host names', () => {
    const servers = usePair({
        config: { hostWhitelist: { enabled: true, scan: true, hosts: ['tavern.example', '.wild.example'] } },
    });

    test.for([
        ['tavern.example', 200],
        ['tavern.example:8000', 200],
        ['TAVERN.example', 403],
        ['sub.tavern.example', 403],
        ['wild.example', 200],
        ['a.b.wild.example', 200],
        ['other.example', 403],
        ['localhost', 200],
        ['a.localhost', 200],
        ['127.0.0.1', 200],
        ['[::1]', 200],
        ['192.168.1.20:8000', 200],
        ['', 200],
    ])('a request for the host %s', async ([host, status]) => {
        const visitor = servers.visitor();
        await visitor.same({ path: '/', headers: { host: String(host) } }, Number(status));
        await visitor.same({ path: '/csrf-token', headers: { host: String(host) } }, Number(status));
    });

    test('a request for another host is refused before its body is read', async () => {
        const visitor = servers.visitor();
        const host = { host: 'other.example' };
        const refused = await visitor.same({ path: '/api/settings/get', json: {}, headers: host }, 403);
        const unsound = { ...UNSOUND, headers: { ...UNSOUND.headers, ...host } };
        expect((await visitor.same({ path: '/api/settings/get', ...unsound }, 403)).body).toEqual(refused.body);
    });
});

describe('the CSRF check turned off', () => {
    const servers = usePair({ args: { disableCsrf: 'true' } });

    test('a request needs no token', async () => {
        const visitor = servers.visitor();
        const token = await visitor.same({ path: '/csrf-token' }, 200);
        expect(token.raw.body.toString()).toBe('{"token":"disabled"}');
        await visitor.same({ path: '/api/settings/get', json: {}, csrf: false }, 200);
        await visitor.same({ path: '/api/settings/get', json: {}, headers: { 'x-csrf-token': 'anything' } }, 200);
    });
});

describe('CORS turned off', () => {
    const servers = usePair({ config: { cors: { enabled: false } } });

    // The server answers OPTIONS by itself, with the methods of the routes that have the path.
    test.for([
        ['/api/settings/get', 200],
        ['/api/themes/save', 200],
        ['/API/Themes/Save/', 200],
        ['/thumbnail//', 200],
        ['*', 404],
        ['/api/ping', 404],
        ['/api/themes/no-such-route', 404],
        ['/api/themes', 404],
        ['/api/no-such-router/x', 404],
    ])('OPTIONS %s', async ([target, status]) => {
        const visitor = await servers.open();
        await visitor.same({ method: 'OPTIONS', path: String(target) }, Number(status));
    });
});
