import path from 'node:path';
import process from 'node:process';
import { defineConfig } from '@playwright/test';

/**
 * Browser tests. Each worker starts its own server on its own data root (see tests/util/e2e-fixtures.js), so no
 * server needs to run beforehand, and tests in different workers cannot see each other's data. See tests/README.md.
 */

/** @type {import('@playwright/test').PlaywrightTestConfig<import('./tests/util/e2e-fixtures.js').TestOptions>} */
export default defineConfig({
    testDir: 'tests',
    testMatch: '*.e2e.js',
    globalSetup: './tests/util/e2e-global-setup.js',
    outputDir: 'tests/.cache/test-results',
    use: {
        video: 'retain-on-failure',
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
            // Unit tests of browser modules, run in a loaded app: one page per worker, see tests/in-page/README.md.
            name: 'in-page',
            testDir: 'tests/in-page',
            // A trace snapshots the whole app at each page.evaluate: it would make these tests 30 times slower.
            use: { restoreBetweenTests: false, trace: 'off' },
        },
        {
            // What the user does and sees in the app, on the data of a new install.
            name: 'app',
            testMatch: ['ui/*.e2e.js', 'journeys/*.e2e.js'],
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
