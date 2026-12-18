import { execFileSync } from 'node:child_process';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { defineConfig } from 'vitest/config';

// Read the actual mounts once for all workers. The route manifest itself stays independent of the framework.
const printRoutes = path.join(import.meta.dirname, 'tests', 'contract', 'print-routes.js');
const mounts = execFileSync(process.execPath, [printRoutes, '--hono-mounts'], { encoding: 'utf8' });

/**
 * Contract tests: the same requests sent to the server of the working tree and to the reference server, which must
 * answer the same. See tests/contract/README.md.
 */
export default defineConfig({
    test: {
        include: ['tests/contract/**/*.contract.js'],
        environment: 'node',
        // Each worker starts two servers. Splitting a suite into more files should not start dozens at once.
        maxWorkers: Math.min(4, availableParallelism()),
        env: { CONTRACT_HONO_MOUNTS: mounts },
        // Makes the checkout of the reference commit, once.
        globalSetup: ['tests/contract/util/reference.js'],
        testTimeout: 30_000,
    },
});
