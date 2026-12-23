import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { parseCommandLine } from '../../src/command-line.ts';

function listenOptions() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oni-listen-'));
    try {
        const config = path.join(dir, 'config.yaml');
        fs.copyFileSync(new URL('../../default/config.yaml', import.meta.url), config);
        return parseCommandLine(['node', 'server.js', '--configPath', config, '--dataRoot', dir, '--listen']);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

const options = listenOptions();

test.each(['::1', '[::1]'])('listening on %s keeps the IPv6 socket on loopback', (listenAddressIPv6) => {
    const args = { ...options, listenAddressIPv6 };
    expect(args.getIPv6ListenUrl().hostname).toBe('[::1]');
});

test('a malformed listen address cannot widen the bind to every interface', () => {
    const args = { ...options, listenAddressIPv4: '127.0.0.999', listenAddressIPv6: '[::1' };
    expect(() => args.getIPv4ListenUrl()).toThrow(/IPv4/);
    expect(() => args.getIPv6ListenUrl()).toThrow(/IPv6/);
});

test('automatic browser launch skips a listener that failed to start', async () => {
    const args = { ...options, browserLaunchHostname: 'auto', browserLaunchAvoidLocalhost: true };
    const result = { useIPv4: true, useIPv6: true, v4Failed: false, v6Failed: true };
    expect(await args.getBrowserLaunchHostname(result)).toBe('127.0.0.1');
});
