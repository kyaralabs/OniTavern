/**
 * Fixtures for the in-page tests: unit tests of browser modules, run in a loaded app. Import `test` and `expect`
 * from here. See README.md in this folder.
 *
 * Loading the app takes more than a second, so each worker loads it once and hands the same page to all its tests.
 * Before each test, the app state that tests change is put back as it was when the app loaded; after each test,
 * the state that cannot be put back from outside is compared with the load, and a difference fails the test.
 *
 * With E2E_FRESH_PAGE=1, each test gets its own page and its own app load instead: a test that passes in both
 * modes does not depend on what ran before it.
 */
import process from 'node:process';
import { test as base, expect, openApp } from '../util/e2e-fixtures.js';

const FRESH_PAGE = process.env.E2E_FRESH_PAGE === '1';

/**
 * Runs in the page. Installs the harness once per app load: it records the state the tests change, puts it back
 * (`restore`), and lists what it could not put back (`check`).
 *
 * - Restored: the data in `power_user`, `extension_settings` (global variables) and `chat_metadata` (local
 *   variables), down to every nested object; the `console` methods; macros that a test added to the macro
 *   registry; pre- and post-processors that a test added to the macro engine.
 * - Checked: macros that a test replaced or removed; hooks added to the MessageFormatter singleton and providers
 *   added to the MacroEnvBuilder singleton, which have no remove method; macros added to the legacy MacrosParser;
 *   the `name1`, `name2`, `this_chid` and `selected_group` bindings, which cannot be set from outside.
 * @param {string} action `install`, `restore` or `check`
 * @returns {Promise<string[]>} For `check`, a description of each leak
 */
async function harness(action) {
    if (action !== 'install') {
        // @ts-ignore the harness is a property of the test page only
        return window.__inPageHarness[action]();
    }

    const [
        script,
        { power_user },
        { extension_settings },
        groupChats,
        macros,
        registry,
        engine,
        envBuilder,
        formatter,
    ] = await Promise.all([
        import('/script.js'),
        import('/scripts/power-user.js'),
        import('/scripts/extensions.js'),
        import('/scripts/group-chats.js'),
        import('/scripts/macros.js'),
        import('/scripts/macros/engine/MacroRegistry.js'),
        import('/scripts/macros/engine/MacroEngine.js'),
        import('/scripts/macros/engine/MacroEnvBuilder.js'),
        import('/scripts/message-formatter.js'),
    ]);
    const { MacrosParser } = macros;
    const { MacroRegistry } = registry;
    const { MacroEngine } = engine;
    const { MacroEnvBuilder } = envBuilder;
    const { MessageFormatter } = formatter;

    // Plain data: a tree of plain objects and arrays. The snapshot keeps each container and its entries, so that
    // restoring puts back the same objects, not copies: other modules may hold references to them.
    /** @param {any} value */
    const isPlain = (value) =>
        Array.isArray(value) ||
        (value !== null &&
            typeof value === 'object' &&
            [Object.prototype, null].includes(Object.getPrototypeOf(value)));

    /**
     * @param {any} value
     * @param {Map<object, object>} seen
     * @returns {any}
     */
    const snapshotTree = (value, seen = new Map()) => {
        if (!isPlain(value)) {
            return { value };
        }
        if (seen.has(value)) {
            return seen.get(value);
        }
        const node = { container: value, entries: [] };
        seen.set(value, node);
        node.entries = Object.keys(value).map((key) => [key, snapshotTree(value[key], seen)]);
        return node;
    };

    /**
     * @param {any} node
     * @param {Set<object>} done
     * @returns {any} The restored value
     */
    const restoreTree = (node, done = new Set()) => {
        if (!('container' in node)) {
            return node.value;
        }
        const target = node.container;
        if (done.has(target)) {
            return target;
        }
        done.add(target);
        const keys = new Set(node.entries.map(([key]) => key));
        if (Array.isArray(target) && target.length !== node.entries.length) {
            target.length = node.entries.length;
        }
        for (const key of Object.keys(target)) {
            if (!keys.has(key)) {
                delete target[key];
            }
        }
        for (const [key, child] of node.entries) {
            const value = restoreTree(child, done);
            if (!Object.is(target[key], value)) {
                target[key] = value;
            }
        }
        return target;
    };

    const consoleMethods = ['log', 'info', 'warn', 'error', 'debug', 'trace'];
    const legacyMacroNames = () => {
        // The iterator lists the legacy macros only while the new engine is off. It does not log, unlike `get`.
        const engineOn = power_user.experimental_macro_engine;
        power_user.experimental_macro_engine = false;
        try {
            return [...MacrosParser].map((macro) => macro.key).sort();
        } finally {
            power_user.experimental_macro_engine = engineOn;
        }
    };
    const bindings = () => ({
        name1: script.name1,
        name2: script.name2,
        this_chid: script.this_chid,
        selected_group: groupChats.selected_group,
    });

    const snapshot = {
        data: snapshotTree({ power_user, extension_settings, chat_metadata: script.chat_metadata }),
        chatMetadata: script.chat_metadata,
        console: consoleMethods.map((name) => console[name]),
        macros: new Map(MacroRegistry.getAllMacros().map((macro) => [macro.name.toLowerCase(), macro])),
        legacyMacros: JSON.stringify(legacyMacroNames()),
        bindings: bindings(),
    };

    // Registrations that tests make on the singletons. The singletons keep them in private fields: the harness
    // sees them by wrapping the methods on the instance. The wrappers call the class's own methods.
    /** @type {{ remove: () => void }[]} */
    const processors = [];
    /** @type {string[]} */
    const unremovable = [];
    /**
     * @param {object} instance
     * @param {string} method
     * @param {(args: any[]) => void} record
     */
    const watch = (instance, method, record) => {
        const original = instance[method];
        instance[method] = function (...args) {
            const result = original.apply(this, args);
            record(args);
            return result;
        };
    };
    for (const kind of ['Pre', 'Post']) {
        watch(MacroEngine, `add${kind}Processor`, ([handler]) =>
            processors.push({ remove: () => MacroEngine[`remove${kind}Processor`](handler) }),
        );
    }
    watch(MessageFormatter, 'addHook', ([fn]) => unremovable.push(`a MessageFormatter hook: ${String(fn)}`));
    watch(MacroEnvBuilder, 'registerProvider', ([fn]) => unremovable.push(`a MacroEnvBuilder provider: ${String(fn)}`));

    const restore = () => {
        restoreTree(snapshot.data);
        consoleMethods.forEach((name, i) => {
            console[name] = snapshot.console[i];
        });
        // Remove what was added. What was replaced or removed cannot be put back: `check` reports it.
        for (const macro of MacroRegistry.getAllMacros()) {
            if (!snapshot.macros.has(macro.name.toLowerCase())) {
                MacroRegistry.unregisterMacro(macro.name);
            }
        }
        // Each processor was added once: removing it again would remove a later registration of the same handler.
        processors.splice(0).forEach((processor) => processor.remove());
        return [];
    };

    const check = () => {
        restore();
        const leaks = unremovable.splice(0);
        if (script.chat_metadata !== snapshot.chatMetadata) {
            leaks.push('chat_metadata was replaced by another object');
        }
        const current = new Map(MacroRegistry.getAllMacros().map((macro) => [macro.name.toLowerCase(), macro]));
        for (const [key, macro] of snapshot.macros) {
            if (!current.has(key)) {
                leaks.push(`the macro "${macro.name}" was removed from the registry`);
            } else if (current.get(key) !== macro) {
                leaks.push(`the macro "${macro.name}" was replaced in the registry`);
            }
        }
        const legacy = JSON.stringify(legacyMacroNames());
        if (legacy !== snapshot.legacyMacros) {
            leaks.push(`the legacy MacrosParser macros changed from ${snapshot.legacyMacros} to ${legacy}`);
        }
        for (const [name, value] of Object.entries(bindings())) {
            if (!Object.is(value, snapshot.bindings[name])) {
                leaks.push(
                    `${name} changed from ${JSON.stringify(snapshot.bindings[name])} to ${JSON.stringify(value)}`,
                );
            }
        }
        return leaks;
    };

    // @ts-ignore the harness is a property of the test page only
    window.__inPageHarness = { restore, check };
    return [];
}

/**
 * Loads the app in the page and installs the harness.
 * @param {import('@playwright/test').Page} page
 */
async function loadApp(page) {
    await openApp(page);
    await page.evaluate(harness, 'install');
}

/**
 * @param {import('@playwright/test').Browser} browser
 * @param {string} baseURL
 */
function newContext(browser, baseURL) {
    return browser.newContext({ baseURL, timezoneId: 'UTC', locale: 'en-US' });
}

/** @typedef {import('@playwright/test').PlaywrightTestArgs & import('@playwright/test').PlaywrightTestOptions & import('../util/e2e-fixtures.js').TestFixtures} BaseTestFixtures */
/** @typedef {import('@playwright/test').PlaywrightWorkerArgs & import('@playwright/test').PlaywrightWorkerOptions & import('../util/e2e-fixtures.js').WorkerFixtures} BaseWorkerFixtures */
/** @typedef {{ appPage: import('@playwright/test').Page | null }} InPageWorkerFixtures The worker's page, or null with E2E_FRESH_PAGE=1 */

/** @type {import('@playwright/test').Fixtures<{}, InPageWorkerFixtures, BaseTestFixtures, BaseWorkerFixtures>} */
const fixtures = {
    appPage: [
        async ({ browser, server }, use) => {
            if (FRESH_PAGE) {
                await use(null);
                return;
            }
            const context = await newContext(browser, server.url);
            const page = await context.newPage();
            await loadApp(page);
            await use(page);
            await context.close();
        },
        { scope: 'worker', timeout: 120_000 },
    ],

    page: async ({ appPage, browser, server }, use, testInfo) => {
        if (!appPage) {
            // Fresh page: the user data and the app are loaded again for this test alone.
            server.restoreUserData();
            const context = await newContext(browser, server.url);
            const page = await context.newPage();
            await loadApp(page);
            await use(page);
            const leaks = testInfo.status === testInfo.expectedStatus ? await page.evaluate(harness, 'check') : [];
            await context.close();
            failOnLeaks(leaks);
            return;
        }

        await appPage.evaluate(harness, 'restore');

        // The page is an EventEmitter at run time, but its type only declares the methods to add and remove listeners.
        const events = /** @type {import('node:events').EventEmitter} */ (/** @type {unknown} */ (appPage));
        const listeners = new Map(events.eventNames().map((name) => [name, events.listeners(name)]));
        await use(appPage);

        // Remove the event listeners the test added on the page, such as console listeners.
        for (const name of events.eventNames()) {
            const before = listeners.get(name) ?? [];
            for (const listener of events.listeners(name)) {
                if (!before.includes(listener)) {
                    events.off(name, /** @type {(...args: any[]) => void} */ (listener));
                }
            }
        }
        if (testInfo.status === testInfo.expectedStatus) {
            const leaks = await appPage.evaluate(harness, 'check');
            failOnLeaks(leaks);
        }
    },
};

/**
 * `test` with the fixtures above. TypeScript cannot infer their types from `fixtures` (checked against its type
 * annotation), so they are given here.
 * @type {import('@playwright/test').TestType<BaseTestFixtures, BaseWorkerFixtures & InPageWorkerFixtures>}
 */
export const test = base.extend(/** @type {any} */ (fixtures));

/**
 * @param {string[]} leaks
 */
function failOnLeaks(leaks) {
    if (leaks.length > 0) {
        throw new Error(
            'The test left state behind that cannot be put back for the next test. Clean it up in the test:\n- ' +
                leaks.join('\n- '),
        );
    }
}

export { expect };
