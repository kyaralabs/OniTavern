import path from 'node:path';
import process from 'node:process';
import { defineConfig } from '@playwright/test';
import type { TestOptions } from './tests/util/e2e-fixtures.ts';

/**
 * Browser tests. Each worker starts its own server on its own data root (see tests/util/e2e-fixtures.ts), so no
 * server needs to run beforehand, and tests in different workers cannot see each other's data. See tests/README.md.
 */
export default defineConfig<TestOptions>({
    globalSetup: './src/web-build.ts',
    testDir: 'tests',
    testMatch: '*.e2e.ts',
    outputDir: 'tests/.cache/test-results',
    use: {
        video: process.env.CI ? 'off' : 'retain-on-failure',
        screenshot: 'only-on-failure',
        trace: 'retain-on-failure',
        timezoneId: 'UTC',
        locale: 'en-US',
    },
    // A flaky test fails the run: retries would hide it.
    retries: 0,
    workers: process.env.CI ? 4 : undefined,
    fullyParallel: true,
    forbidOnly: !!process.env.CI,
    reporter: process.env.CI
        ? [['list'], ['github'], ['html', { open: 'never', outputFolder: 'tests/.cache/playwright-report' }]]
        : 'list',
    // One reviewable file per snapshot, next to the test: golden/__snapshots__/<name>.json
    snapshotPathTemplate: '{testDir}/{testFileDir}/__snapshots__/{arg}{ext}',
    projects: [
        {
            // What the user does and sees in the app, on the data of a new install.
            name: 'app',
            testDir: 'tests/ui',
        },
        {
            // Prompt snapshots, on the golden user data. See tests/golden/README.md.
            name: 'golden',
            testDir: 'tests/golden',
            use: {
                userTemplate: path.join(import.meta.dirname, 'tests', 'fixtures', 'golden-data', 'default-user'),
                restoreBetweenTests: false,
            },
        },
    ],
});
