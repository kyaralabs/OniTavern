/**
 * Fixtures for the Playwright tests. Import `test` and `expect` from here, not from '@playwright/test'.
 *
 * Each worker starts its own server, on its own data root, and its own mock Chat Completion provider. Tests in
 * different workers share nothing, so they can run in parallel. Within a worker, tests run one after another, and
 * the `app` tests start from the same user data: before each one, the user folder is put back as it was when the
 * worker's server started. See tests/README.md.
 */
import fs from 'node:fs';
import path from 'node:path';
import { test as base, expect } from '@playwright/test';
import { MockServer } from './mock-server.js';
import { ApiClient, CACHE_ROOT, createDataRoot, startServer } from './test-server.js';

/**
 * Folders that the tests never change and that are slow to copy. They are not restored between tests.
 */
const NOT_RESTORED = new Set(['backgrounds']);

/** Where the workers' data roots go. */
const E2E_ROOT = path.join(CACHE_ROOT, 'e2e');

/**
 * @typedef {object} WorkerServer
 * @property {string} url Server URL
 * @property {string} dataRoot Data root
 * @property {string} userDir Folder of the default user, in the data root
 * @property {() => void} restoreUserData Puts the user folder back as it was when the server started
 * @property {(change: (settings: any) => void) => void} changeSettings Changes the saved settings.json
 */

/**
 * @typedef {object} TestOptions
 * @property {string|undefined} userTemplate User data folder copied into the worker's data root, or undefined for
 * the data of a new install
 * @property {boolean} restoreBetweenTests Whether each test starts from the user data the server started with
 */

/** @typedef {{ restoreUserData: void }} TestFixtures */
/** @typedef {TestOptions & { server: WorkerServer, mock: MockServer }} WorkerFixtures */
/**
 * @typedef {import('@playwright/test').Fixtures<
 *   TestFixtures,
 *   WorkerFixtures,
 *   import('@playwright/test').PlaywrightTestArgs & import('@playwright/test').PlaywrightTestOptions,
 *   import('@playwright/test').PlaywrightWorkerArgs & import('@playwright/test').PlaywrightWorkerOptions
 * >} AppFixtures
 */

/** @type {AppFixtures} */
const fixtures = {
    userTemplate: [undefined, { scope: 'worker', option: true }],
    restoreBetweenTests: [true, { scope: 'worker', option: true }],

    server: [
        async ({ userTemplate }, use, workerInfo) => {
            // A new folder for each worker of each run, so that two runs at the same time do not share one.
            fs.mkdirSync(E2E_ROOT, { recursive: true });
            const dataRoot = fs.mkdtempSync(
                path.join(E2E_ROOT, `${workerInfo.project.name}-${workerInfo.parallelIndex}-`),
            );
            const userDir = path.join(dataRoot, 'default-user');
            /** @type {Awaited<ReturnType<typeof startServer>> | undefined} */
            let server;
            try {
                createDataRoot({
                    dataRoot,
                    userTemplate,
                    // Servers in other workers start at the same time: each one gets a copy of the compiled libraries.
                    copyWebpackCache: true,
                });
                server = await startServer({ dataRoot });

                /** @param {(settings: any) => void} change */
                const changeSettings = (change) => {
                    const file = path.join(userDir, 'settings.json');
                    const settings = JSON.parse(fs.readFileSync(file, 'utf8'));
                    change(settings);
                    fs.writeFileSync(file, JSON.stringify(settings, null, 4));
                };

                if (!userTemplate) {
                    // A new install shows the onboarding popup on its first load. The tests start after it.
                    changeSettings((settings) => {
                        settings.firstRun = false;
                    });
                }

                // The server keeps the size and kind of each background in a file that it fills on the first request,
                // which takes a second. Fill it once, so that the copy restored before each test has it.
                const api = await new ApiClient(server.url).init();
                await api.postJson('/api/backgrounds/all');

                const pristine = path.join(dataRoot, 'pristine-user');
                fs.cpSync(userDir, pristine, {
                    recursive: true,
                    filter: (source) => !NOT_RESTORED.has(path.relative(userDir, source)),
                });

                const restoreUserData = () => {
                    for (const name of fs.readdirSync(userDir)) {
                        if (!NOT_RESTORED.has(name)) {
                            fs.rmSync(path.join(userDir, name), { recursive: true, force: true });
                        }
                    }
                    fs.cpSync(pristine, userDir, { recursive: true });
                };

                await use({ url: server.url, dataRoot, userDir, restoreUserData, changeSettings });
            } finally {
                // Also when the setup above fails, so that no server outlives the worker.
                await server?.stop();
                fs.rmSync(dataRoot, { recursive: true, force: true });
            }
        },
        { scope: 'worker', timeout: 180_000 },
    ],

    mock: [
        // Playwright reads the fixtures a fixture needs from this pattern, so it must be there, even empty.
        // eslint-disable-next-line no-empty-pattern
        async ({}, use) => {
            const mock = new MockServer({ port: 0 });
            await mock.start();
            await use(mock);
            await mock.stop();
        },
        { scope: 'worker' },
    ],

    baseURL: useServerUrl,

    restoreUserData: [
        async ({ server, mock, restoreBetweenTests }, use) => {
            if (restoreBetweenTests) {
                server.restoreUserData();
            }
            mock.reset();
            await use();
        },
        { auto: true },
    ],
};

/**
 * The page's base URL: the worker's server.
 * @param {{ server: WorkerServer }} fixtures
 * @param {(url: string) => Promise<void>} use
 */
async function useServerUrl({ server }, use) {
    await use(server.url);
}

/**
 * Playwright's `test`, with the fixtures above. TypeScript cannot infer their types from `fixtures` (checked against
 * AppFixtures), so they are given here.
 * @type {import('@playwright/test').TestType<
 *   import('@playwright/test').PlaywrightTestArgs & import('@playwright/test').PlaywrightTestOptions & TestFixtures,
 *   import('@playwright/test').PlaywrightWorkerArgs & import('@playwright/test').PlaywrightWorkerOptions & WorkerFixtures
 * >}
 */
export const test = base.extend(/** @type {any} */ (fixtures));

export { expect };

/**
 * Opens the app and waits until it has finished starting.
 *
 * The loading screen goes away before the app emits APP_READY, and its handlers still change the page: the welcome
 * screen fills the chat and Quick Reply runs its startup commands. The event emitter keeps the arguments of
 * APP_READY, to call later listeners with them, once all of its handlers have finished.
 * @param {import('@playwright/test').Page} page
 */
export async function openApp(page) {
    await page.goto('/');
    await page.waitForFunction(() => document.getElementById('preloader') === null, null, { timeout: 60_000 });
    await page.waitForFunction(() => {
        const { eventSource, eventTypes } = window['SillyTavern'].getContext();
        return eventSource.autoFireLastArgs.has(eventTypes.APP_READY);
    });
}
