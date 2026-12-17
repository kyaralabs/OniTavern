import path from 'node:path';
import process from 'node:process';
import { defineConfig } from '@playwright/test';

/**
 * The `app` tests run against ST_BASE_URL (or PLAYWRIGHT_BASE_URL) when it is set. Otherwise Playwright starts a
 * server on a new, empty data root, on a port of its own, so the tests never write to a server you use.
 */
const externalURL = process.env.ST_BASE_URL || process.env.PLAYWRIGHT_BASE_URL;
const APP_PORT = 8010;
export const APP_URL = externalURL || `http://127.0.0.1:${APP_PORT}`;

/**
 * The `golden` tests always get their own server, on a copy of the golden user data folder, because they
 * replace its files between tests. See golden/README.md.
 */
export const GOLDEN_PORT = 8011;
export const GOLDEN_DATA_ROOT = path.join(import.meta.dirname, '.cache', 'golden-e2e-data');

export default defineConfig({
    testMatch: '*.e2e.js',
    use: {
        baseURL: APP_URL,
        video: 'only-on-failure',
        screenshot: 'only-on-failure',
    },
    workers: 4,
    fullyParallel: true,
    forbidOnly: !!process.env.CI,
    reporter: process.env.CI ? [['list'], ['github'], ['html', { open: 'never' }]] : 'list',
    // One reviewable file per snapshot, next to the test: golden/__snapshots__/<name>.json
    snapshotPathTemplate: '{testDir}/{testFileDir}/__snapshots__/{arg}{ext}',
    projects: [
        {
            name: 'app',
            testIgnore: 'golden/**',
        },
        {
            name: 'golden',
            testMatch: 'golden/*.e2e.js',
            use: {
                baseURL: `http://127.0.0.1:${GOLDEN_PORT}`,
                timezoneId: 'UTC',
                locale: 'en-US',
            },
        },
    ],
    webServer: [
        ...(externalURL
            ? []
            : [
                  {
                      command: `node util/e2e-server.js --port ${APP_PORT} --data-root .cache/app-e2e-data`,
                      url: `${APP_URL}/version`,
                      reuseExistingServer: false,
                      timeout: 180_000,
                      stdout: /** @type {const} */ ('ignore'),
                  },
              ]),
        {
            command: `node util/e2e-server.js --port ${GOLDEN_PORT} --data-root ${JSON.stringify(GOLDEN_DATA_ROOT)} --template fixtures/golden-data/default-user`,
            url: `http://127.0.0.1:${GOLDEN_PORT}/version`,
            reuseExistingServer: false,
            timeout: 180_000,
            stdout: /** @type {const} */ ('ignore'),
        },
    ],
});
