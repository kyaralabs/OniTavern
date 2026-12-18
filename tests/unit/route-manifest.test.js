/**
 * Checks that the server answers the routes listed in `tests/contract/routes.txt`, no more and no fewer, behind the
 * same middleware in the same order. A route that goes missing or loses its login check in a refactoring fails here.
 *
 * When a change adds, removes or guards a route on purpose, write the list again and commit it:
 * `node tests/contract/print-routes.js --write`.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { expect, test } from 'vitest';

import { REPO_ROOT } from '../util/test-server.js';

test('the server answers the routes of the manifest, behind the same middleware', () => {
    const printed = execFileSync(process.execPath, [path.join(REPO_ROOT, 'tests', 'contract', 'print-routes.js')], {
        encoding: 'utf8',
    });
    const manifest = fs.readFileSync(path.join(REPO_ROOT, 'tests', 'contract', 'routes.txt'), 'utf8');

    expect(printed.split('\n')).toEqual(manifest.split('\n'));
});
