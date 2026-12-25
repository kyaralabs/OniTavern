# OniTavern

OniTavern is a fork of SillyTavern 1.19.1 (<https://github.com/SillyTavern/SillyTavern>) with selected compatibility updates and fixes through 1.20.1. The goal is a streamlined, modernised SillyTavern with a cleaner UI and less legacy, built to be easy to host.

- Server: Node and Hono. `server.js` checks the Node version, then Node runs the TypeScript in `src/` directly.
- The default interface at `/` and `/login` lives in `web/` and uses Svelte 5, strict TypeScript and Tailwind. The launchers build it into `dist/web/` when needed. For a direct Node start or `npm start`, run `npm run build:web` first. `npm run typecheck` includes `svelte-check` with warnings treated as failures. `npm test` includes `npm run test:web` for component tests in Chromium.
- The old interface at `/old` and `/old/login` uses plain JavaScript and jQuery in `public/`. `public/lib.js` lists the npm libraries it uses. The server bundles them with esbuild at start and serves them as `/lib.js` (`src/lib-bundle.ts`). `public/lib/` holds vendored ones.
- From a clean checkout after `npm ci`, `npm run build:archive` makes `dist/OniTavern.zip` with the default interface prebuilt. The manual CI workflow also saves the ZIP as an artifact. Neither publishes a release.
- Lint with `npm run lint`, which also lints `tests/`. Format with `npm run format` (oxfmt, configured in `.oxfmtrc.json`); CI fails on unformatted files.
- Test from the repository root: `npm test` runs everything (`npm run test:unit` for Vitest, a few seconds; `npm run test:contract` for the contract tests, which compare what the server answers with a reference commit, see `tests/contract/README.md`; `npm run test:e2e` for Playwright, which installs Chromium the first time and starts a server per worker by itself). `tests/README.md` says what each kind of test is for and how to run some of them. The golden tests check that user data loads and saves unchanged (`tests/fixtures/golden-data/README.md`) and that prompts stay the same (`tests/golden/README.md`): a diff there means behaviour changed. Update their expectations only when the change is on purpose.
- Write new tests in strict TypeScript. The test suites, shared helpers and Playwright and Vitest configs inherit the server's strict checks. Tests and adapters specific to the old interface stay in JavaScript until that interface is removed. `npm run typecheck:tests` checks both projects and allows no errors.
- Typecheck with `npm run typecheck`. The server code (`server.js`, `src/` and the root scripts) and the tests (`tests/`, checked by `scripts/typecheck-tests.ts`) must have no errors. The browser code in `public/` has known errors: `scripts/typecheck-browser.ts` fails if their count goes over its ceiling, so lower the ceiling when you fix some.

## Simplify the code you touch

When a change touches code, such as a dependency upgrade, also make the simplifications it allows in that code: drop helpers the new version makes unnecessary, merge duplicated logic, and remove dead options. Do it in the same change, not later.

## Keep the incompatibility list up to date

`.github/INCOMPATIBILITIES.md` lists what users and hosts notice when they switch from SillyTavern. When a change removes or changes something that SillyTavern has and that users' data, scripts or setups can depend on, add it to that file in the same change. Say what was removed, where it lived and what to use instead.

`README.md` keeps a short, high-level summary of the same list. Update it only when a change adds a kind of incompatibility the summary does not cover yet.

That covers:

- slash commands and macros;
- HTTP endpoints, `config.yaml` keys, environment variables and command-line flags;
- settings and options users can see or have saved;
- migrations of old data or settings, because removing one stops old files from being upgraded.

SillyTavern extensions and server plugins are not supported. Exports of browser and server modules, `SillyTavern.getContext()`, `window` globals, events, jQuery plugins and the libraries in `public/lib/` can change freely: do not list those changes, and do not keep stubs or aliases for code outside this repository. The extensions in `public/scripts/extensions/` are built in and part of the app, so update them along with the code they use.

## Unused in this repository is not the same as unused

Users' cards, presets and scripts refer to slash commands and macros by name, so one with no callers here can still be in use. Removing one belongs in the incompatibility list. The same goes for a migration: nothing in the repository calls it for current data, but removing it stops old files from being upgraded.
