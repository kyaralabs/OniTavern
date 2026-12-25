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

Playwright builds the Svelte interface once before starting workers so `/` runs the production build. The tests start their own servers on isolated data folders.

## What CI runs

Manual CI runs and `npm test` run all suites. On pull requests, CI always checks lint and formatting. It narrows the other checks only when every changed path fits one of the following groups.

- **Documentation** (the exact files listed in `ci.yml`) needs no tests. The release ZIP still builds and starts if its README or incompatibility list changes.
- **Svelte interface** (`web/src/`, `web/public/`, `web/index.html`) adds typechecking, the ZIP and Docker smoke tests, component tests and both Playwright projects. The golden tests compare mock provider requests with the original recordings.
- **Shared engine JavaScript** adds the Node unit tests and server startup. The HTTP contract suite doesn't execute browser code.

The broadest group wins. Any other path, including a test outside `web/src/`, a build setting, a dependency or server code, runs everything.

Use strict TypeScript for all tests. Run `npm run typecheck:tests` to check the suites, helpers and runner configs.

## Kinds of tests

The Svelte component tests live alongside the components in `web/src/` as `*.test.ts`. They run in a real browser without starting the app server. The folders below are under `tests/`.

| Folder      | Runner     | What it is for                                                                                                                                                                                                                                  |
| ----------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `unit/`     | Vitest     | Server modules and pure functions, in Node. `golden-data.test.ts` starts the real server on the golden user data and checks that it loads and saves it unchanged (see `fixtures/golden-data/README.md`).                                        |
| `ui/`       | Playwright | End-to-end workflows and regressions, including sending, streaming and editing through the mock provider.                                                                                                                                       |
| `golden/`   | Playwright | Snapshots of the exact prompts the app sends, from the golden user data. A diff means prompt building changed; see `golden/README.md`.                                                                                                          |
| `contract/` | Vitest     | What the server answers over HTTP, whatever it is built with: the same requests sent to the working tree and to a reference commit, which must answer the same and leave the same data. Also the list of every route. See `contract/README.md`. |
| `fixtures/` |            | Test data: the golden user data folder and what the tests expect from it.                                                                                                                                                                       |
| `util/`     |            | Helpers: the server starter, the Playwright fixtures, the mock Chat Completion provider.                                                                                                                                                        |

The UI, golden prompt and `golden-data.test.ts` suites describe behaviour to preserve. Prefer adding to these suites for changes that touch a whole workflow.

## Running some of the tests

```sh
npx vitest run util-pure                          # unit tests whose file name matches
npx vitest                                        # watch mode
npx playwright test --project app                 # UI tests
npx playwright test tests/ui/app.e2e.ts           # one file
npx playwright test -g "swipe"                    # tests whose title matches
npx playwright test --repeat-each 5               # look for flaky tests
npx playwright test --ui                          # pick and debug tests in Playwright's UI
```

Failed Playwright tests keep a screenshot and a trace in `tests/.cache/test-results/`. Open the trace with `npx playwright show-trace <path>/trace.zip`. Local runs also keep video on failure. CI skips video recording.

## How the browser tests stay independent

- **A server per worker.** Each Playwright worker starts its own server, on its own data root, and its own mock Chat Completion provider (`util/e2e-fixtures.ts`). Workers share nothing, so tests in different workers cannot see each other's chats, lorebooks or settings.
- **The same data before each test.** In the `app` project, the user data folder is put back before each test as it was when the worker's server started: a new install, onboarding done. The golden tests restore their own data (`golden/golden-utils.ts`).
- **No retries.** A test that fails once fails the run, so a flaky test shows up instead of hiding.
- **No fixed waits.** Wait for a condition (`expect(locator).toHaveText()`, `expect.poll()`, `page.waitForFunction()`), never for a duration.
- **No dependence on the clock or on randomness.** The browser runs in UTC with the `en-US` locale, and the server with `TZ=UTC`. Tests that depend on dates set the page clock (`page.clock.setSystemTime`), and the mock's replies depend only on the request or on what the test tells it to send.

Separate processes keep caches, settings and server-wide changes isolated between workers.

## Writing a browser test

Import `test` and `expect` from `util/e2e-fixtures.ts` for access to the following fixtures.

- `server`: `url`, `userDir` (the user's data folder, to check what was saved) and `changeSettings(fn)` (edits `settings.json`; call it before opening the app).
- `mock`: the mock provider. `mock.url` for the connection settings, `mock.generations` for the requests it received, and `mock.chatHandler` to answer differently from the default echo: a streamed reply whose pieces the test sends when it wants, an error, a reply that never ends.

Use `page.goto('/')` to open the app, then wait for the control the test needs.
