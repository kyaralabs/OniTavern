import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        include: ['tests/unit/**/*.test.{js,ts}'],
        environment: 'node',
        // A test that waits on a server or a file gets 10 seconds, not Vitest's default of 5.
        testTimeout: 10_000,
    },
});
