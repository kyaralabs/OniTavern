# Tests

Run everything from the repository root, after `npm ci`:

```sh
npm test               # unit, contract, then browser tests (installs Chromium for Playwright the first time)
npm run test:unit      # Vitest in Node, a few seconds
npm run test:contract  # the contract tests, about 30 seconds
npm run test:e2e       # Playwright only, about a minute
npm run test:web       # Svelte components in Chromium with Vitest browser mode
npm run typecheck      # includes the tests: typecheck:tests must report no errors
```

Playwright builds the Svelte interface once before starting workers so `/next` runs the production build. The tests start their own servers on isolated data folders.

## What CI runs

Manual CI runs and `npm test` run all suites. On pull requests, CI always checks lint and formatting. It narrows the other checks only when every changed path fits one of the following groups.

- **Documentation** (the exact files listed in `ci.yml`) needs no tests. The release ZIP still builds and starts if its README or incompatibility list changes.
- **Preview** (`web/src/`, `web/public/`, `web/index.html`) adds typechecking, the ZIP and Docker smoke tests, Svelte components and the Playwright app tests in TypeScript or `ConnectionProfiles.e2e.js`. These cover both interfaces wherever they interact. The Node unit and contract suites don't load the preview. The other app tests, in-page tests and current golden scenarios run on the old page.
- **Shared engine JavaScript** adds the Node unit tests, server startup and all Playwright tests, including both golden builds. The HTTP contract suite doesn't execute browser code.

The broadest group wins. Any other path, including a test outside `web/src/`, a build setting, a dependency or server code, runs everything. When golden scenarios start driving `/next`, include them in the preview selection in `ci.yml`.

## TypeScript and the current interface

Use strict TypeScript for new tests. Run `npm run typecheck:tests` to check the TypeScript suites and runner configs under `tsconfig.json` and the remaining JavaScript tests under `jsconfig.json`. Both projects must have zero errors.

The legacy adapters in `golden/` and the tests tied to the current page stay in JavaScript. These include the in-page tests, journeys, UI regressions outside `Preview.e2e.ts`, and the two unit suites for versioned page assets and secret inputs. The shared journey helpers and the golden scenarios are TypeScript.

## Kinds of tests

The Svelte component tests live alongside the components in `web/src/` as `*.test.ts`. They run in a real browser without starting the app server. The folders below are under `tests/`.

| Folder      | Runner     | What it is for                                                                                                                                                                                                                                  |
| ----------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `unit/`     | Vitest     | Server modules and pure functions, in Node. `golden-data.test.ts` starts the real server on the golden user data and checks that it loads and saves it unchanged (see `fixtures/golden-data/README.md`).                                        |
| `journeys/` | Playwright | What a user does in the app, end to end, through the mock provider: send, stream, swipe, edit, delete, regenerate, continue, errors, stop, new chat, character import and export. They check what the user sees and what is saved.              |
| `ui/`       | Playwright | Regression tests for specific bugs in the app's interface.                                                                                                                                                                                      |
| `in-page/`  | Playwright | Unit tests of browser modules (macros, message formatting) that need the loaded app. They share one loaded page per worker; see `in-page/README.md`.                                                                                            |
| `golden/`   | Playwright | Snapshots of the exact prompts the app sends, from the golden user data. A diff means prompt building changed; see `golden/README.md`.                                                                                                          |
| `contract/` | Vitest     | What the server answers over HTTP, whatever it is built with: the same requests sent to the working tree and to a reference commit, which must answer the same and leave the same data. Also the list of every route. See `contract/README.md`. |
| `fixtures/` |            | Test data: the golden user data folder and what the tests expect from it.                                                                                                                                                                       |
| `util/`     |            | Helpers: the server starter, the Playwright fixtures, the mock Chat Completion provider.                                                                                                                                                        |

The journeys, the golden tests and `golden-data.test.ts` describe behaviour to preserve across rewrites. The journey scenarios carry over even when the new interface needs different selectors. Prefer adding to these suites over tests of individual server routes.

## Running some of the tests

```sh
npx vitest run util-pure                          # unit tests whose file name matches
npx vitest                                        # watch mode
npx playwright test --project app                 # journeys and UI tests
npx playwright test tests/journeys/chat.e2e.js    # one file
npx playwright test -g "swipe"                    # tests whose title matches
npx playwright test --repeat-each 5               # look for flaky tests
npx playwright test --ui                          # pick and debug tests in Playwright's UI
```

Failed Playwright tests keep a screenshot and, outside the in-page suite, a trace in `tests/.cache/test-results/`. Open the trace with `npx playwright show-trace <path>/trace.zip`. Local runs also keep video on failure. CI skips video recording.

## How the browser tests stay independent

- **A server per worker.** Each Playwright worker starts its own server, on its own data root, and its own mock Chat Completion provider (`util/e2e-fixtures.ts`). Workers share nothing, so tests in different workers cannot see each other's chats, lorebooks or settings. A server starts in about a second: it bundles the frontend libraries (`/lib.js`) in memory as it starts, with nothing to cache or share between workers.
- **The same data before each test.** In the `app` project, the user data folder is put back before each test as it was when the worker's server started: a new install, onboarding done. The golden tests restore their own data (`golden/golden-utils.ts`).
- **No retries.** A test that fails once fails the run, so a flaky test shows up instead of hiding.
- **No fixed waits.** Wait for a condition (`expect(locator).toHaveText()`, `expect.poll()`, `page.waitForFunction()`), never for a duration.
- **No dependence on the clock or on randomness.** The browser runs in UTC with the `en-US` locale, and the server with `TZ=UTC`. Tests that depend on dates set the page clock (`page.clock.setSystemTime`), and the mock's replies depend only on the request or on what the test tells it to send.

Why a server per worker rather than a user account per worker on one server: the server keeps state in memory (caches, settings, the frontend library bundle), and some tests change server-wide data. Separate processes cannot leak into each other; a server costs under two seconds to start and about 150 MB of memory.

## Writing a browser test

Import `test` and `expect` from `util/e2e-fixtures.ts` (or `in-page/fixtures.js` for the in-page tests), not from `@playwright/test`. The fixtures it adds:

- `server`: `url`, `userDir` (the user's data folder, to check what was saved) and `changeSettings(fn)` (edits `settings.json`; call it before opening the app).
- `mock`: the mock provider. `mock.url` for the connection settings, `mock.generations` for the requests it received, and `mock.chatHandler` to answer differently from the default echo: a streamed reply whose pieces the test sends when it wants, an error, a reply that never ends.
- `openApp(page)`: opens the app and waits until it has loaded.
