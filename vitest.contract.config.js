import { defineConfig } from 'vitest/config';

/**
 * Contract tests: the same requests sent to the server of the working tree and to the reference server, which must
 * answer the same. See tests/contract/README.md.
 */
export default defineConfig({
    test: {
        include: ['tests/contract/**/*.contract.js'],
        environment: 'node',
        // Makes the checkout of the reference commit, once.
        globalSetup: ['tests/contract/util/reference.js'],
        testTimeout: 30_000,
    },
});
