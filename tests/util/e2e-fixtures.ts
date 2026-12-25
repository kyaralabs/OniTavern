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
import { test as base, expect, type Page } from '@playwright/test';
import { MockServer } from './mock-server.ts';
import { ApiClient, CACHE_ROOT, createDataRoot, startServer } from './test-server.ts';

/**
 * Folders that the tests never change and that are slow to copy. They are not restored between tests.
 */
const NOT_RESTORED = new Set(['backgrounds']);

/** Where the workers' data roots go. */
const E2E_ROOT = path.join(CACHE_ROOT, 'e2e');

// The installed fixture has these sections, including fields that the Svelte interface does not edit.
type InstalledSettings = import('../../shared/contracts/settings.ts').Settings & {
    oai_settings: Record<string, unknown>;
    power_user: Record<string, unknown>;
    world_info_settings: Record<string, unknown>;
    extension_settings: Record<string, unknown> & {
        memory: { promptInterval: number };
        quickReply: { quickReplyEnabled: boolean };
    };
};

export interface WorkerServer {
    url: string;
    dataRoot: string;
    userDir: string;
    restoreUserData: () => void;
    changeSettings: (change: (settings: InstalledSettings) => void) => void;
}

export interface TestOptions {
    /** Folder copied into the worker's data root. Omit for a new installation. */
    userTemplate: string | undefined;
    restoreBetweenTests: boolean;
}

export type TestFixtures = { restoreUserData: void };
export type WorkerFixtures = TestOptions & { server: WorkerServer; mock: MockServer };

export const test = base.extend<TestFixtures, WorkerFixtures>({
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

            let server: Awaited<ReturnType<typeof startServer>> | undefined;
            try {
                createDataRoot({ dataRoot, userTemplate });
                server = await startServer({ dataRoot });

                const changeSettings: WorkerServer['changeSettings'] = (change) => {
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
        { scope: 'worker', timeout: 60_000 },
    ],

    mock: [
        // Playwright reads the fixtures a fixture needs from this pattern, so it must be there, even empty.
        // oxlint-disable-next-line no-empty-pattern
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
});

// The page uses the server assigned to its worker.
async function useServerUrl({ server }: { server: WorkerServer }, use: (url: string) => Promise<void>) {
    await use(server.url);
}

export { expect };

// Closing the original page can flush a pending settings write after the next test
// restores its fixture. Use only in scenarios that never need to persist settings.
export function ignoreSettingsSaves(page: Page) {
    return page.route('**/api/settings/save', (route) => route.fulfill({ json: { result: 'ok' } }));
}

export async function openApp(page: Page) {
    await page.goto('/old');
    await waitForApp(page);
}

/**
 * The loading screen goes away before the app emits APP_READY, and its handlers still change the page: the welcome
 * screen fills the chat and Quick Reply runs its startup commands. The event emitter keeps the arguments of
 * APP_READY, to call later listeners with them, once all of its handlers have finished.
 */
export async function waitForApp(page: Page) {
    await page.waitForFunction(() => document.getElementById('preloader') === null, null, { timeout: 60_000 });
    await page.waitForFunction(() => {
        type ReadyContext = {
            eventSource: { autoFireLastArgs: Map<string, unknown> };
            eventTypes: { APP_READY: string };
        };
        const appWindow = window as typeof window & { SillyTavern: { getContext(): ReadyContext } };
        const { eventSource, eventTypes } = appWindow.SillyTavern.getContext();
        return eventSource.autoFireLastArgs.has(eventTypes.APP_READY);
    });
}
