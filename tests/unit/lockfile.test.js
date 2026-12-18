/**
 * Checks that the lockfile can install the image library on every platform. npm leaves the packages of other
 * platforms out of a lockfile that it writes anew on one of them, and an install from such a lockfile has no
 * image library there.
 */
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';

import { REPO_ROOT } from '../util/test-server.js';

const lock = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package-lock.json'), 'utf8'));

test('the lockfile holds the build of sharp for every platform, and the WebAssembly build for the others', () => {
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
    expect(builds.filter((name) => !lock.packages[`node_modules/${name}`])).toEqual([]);
    // sharp and its builds are made for one version of each other.
    expect(lock.packages['node_modules/@img/sharp-wasm32'].version).toBe(sharp.version);
});
