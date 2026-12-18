/**
 * What the server listens on when it is not plain HTTP on IPv4: TLS with a certificate, and IPv6.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';

import { usePair } from './util/pair.js';

/**
 * @returns {string | null} A folder with a certificate that this machine signed for itself and its key, or null
 * where there is no `openssl` to make them
 */
function makeCertificate() {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'onitavern-cert-'));
    const [key, cert] = [path.join(folder, 'key.pem'), path.join(folder, 'cert.pem')];
    try {
        const subject = ['-subj', '/CN=localhost'];
        execFileSync(
            'openssl',
            ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', ...subject, '-keyout', key, '-out', cert],
            {
                stdio: 'ignore',
            },
        );
        return folder;
    } catch {
        return null;
    }
}

/**
 * @returns {Promise<boolean>} Whether this machine has an IPv6 loopback address to listen on
 */
function hasIPv6() {
    return new Promise((resolve) => {
        const server = net.createServer();
        server.once('error', () => resolve(false));
        server.listen(0, '::1', () => server.close(() => resolve(true)));
    });
}

const certificate = makeCertificate();
afterAll(() => certificate && fs.rmSync(certificate, { recursive: true, force: true }));

describe.skipIf(!certificate)('TLS', () => {
    const servers = usePair({
        origin: 'https://127.0.0.1',
        args: {
            ssl: 'true',
            certPath: path.join(certificate ?? '', 'cert.pem'),
            keyPath: path.join(certificate ?? '', 'key.pem'),
        },
    });

    test('pages, the session cookie and a route', async () => {
        const visitor = servers.visitor();
        await visitor.same({ path: '/' }, 200);
        const token = await visitor.same({ path: '/csrf-token' }, 200);
        expect(token.headers['set-cookie']).toHaveLength(2);
        await visitor.same({ path: '/api/settings/get', json: {} }, 200);
        await visitor.same({ path: '/scripts' }, 301);
        await visitor.same({ path: '/', headers: { 'accept-encoding': 'br' } }, 200);
    });
});

describe.skipIf(!(await hasIPv6()))('IPv6', () => {
    const servers = usePair({ origin: 'http://[::1]', args: { enableIPv6: 'true', enableIPv4: 'false' } });

    test('pages, the session cookie and a route', async () => {
        const visitor = servers.visitor();
        await visitor.same({ path: '/' }, 200);
        await visitor.same({ path: '/csrf-token' }, 200);
        await visitor.same({ path: '/api/settings/get', json: {} }, 200);
    });
});
