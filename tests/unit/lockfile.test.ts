/**
 * npm can leave other platforms' native packages out when regenerating the lockfile with node_modules present.
 * The server and browser build still need those binaries on the host that runs the launchers.
 */
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';

import { REPO_ROOT } from '../util/test-server.ts';

const lock = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package-lock.json'), 'utf8'));

test.each(['sharp', 'esbuild', 'rolldown', '@tailwindcss/oxide', 'lightningcss'])(
    'the lockfile includes every platform build declared by %s',
    (name) => {
        const builds = Object.keys(lock.packages[`node_modules/${name}`].optionalDependencies);
        expect(builds.filter((build) => !lock.packages[`node_modules/${build}`])).toEqual([]);
    },
);

test('sharp supports the main host platforms and has a matching WebAssembly fallback', () => {
    const sharp = lock.packages['node_modules/sharp'];
    const builds = Object.keys(sharp.optionalDependencies);

    // Windows, macOS, Linux on ARM, and the musl build that the Docker image runs.
    expect(builds).toEqual(
        expect.arrayContaining([
            '@img/sharp-win32-x64',
            '@img/sharp-darwin-arm64',
            '@img/sharp-linux-arm64',
            '@img/sharp-linuxmusl-x64',
        ]),
    );
    // sharp and its builds are made for one version of each other.
    expect(lock.packages['node_modules/@img/sharp-wasm32'].version).toBe(sharp.version);
});
