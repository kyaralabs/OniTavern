# OniTavern

OniTavern is a fork of SillyTavern 1.19.1 (<https://github.com/SillyTavern/SillyTavern>) with selected compatibility updates and fixes through 1.20.2. The goal is a streamlined, modernised SillyTavern with a cleaner UI and less legacy, built to be easy to host.

When bringing in a newer SillyTavern release, set the version in `package.json` and `package-lock.json` to that release. In the same change, update the “Based on” line and release link in `README.md`, the version above in `AGENTS.md` (`CLAUDE.md` links here) and the opening sentence of `.github/INCOMPATIBILITIES.md`. Keep comparison labels tied to the version measured.

- Server: Node and Hono. `server.js` checks the Node version, then Node runs the TypeScript in `src/` directly.
- The browser interface at `/` and `/login` lives in `web/` and uses Svelte 5, strict TypeScript and Tailwind. The launchers build it into `dist/web/` when needed. For a direct Node start or `npm start`, run `npm run build:web` first. The server serves icons, fallback images, the message sound and document readers from `static/`. The prompt engine in `shared/engine/` uses strict TypeScript. Use explicit `.ts` imports so Node can run it directly in tests.
- From a clean checkout after `npm ci`, `npm run build:archive` makes `dist/OniTavern.zip` with the interface prebuilt. The manual CI workflow also saves the ZIP as an artifact. Neither publishes a release.
- Lint with `npm run lint`, which also lints `tests/`. Format with `npm run format` (oxfmt, configured in `.oxfmtrc.json`); CI fails on unformatted files.
- Test from the repository root: `npm test` runs everything (`npm run test:unit` for Vitest, a few seconds; `npm run test:contract` for the contract tests, which compare what the server answers with a reference commit, see `tests/contract/README.md`; `npm run test:e2e` for Playwright, which installs Chromium the first time and starts a server per worker by itself). `tests/README.md` says what each kind of test is for and how to run some of them. The golden tests check that user data loads and saves unchanged (`tests/fixtures/golden-data/README.md`) and that prompts stay the same (`tests/golden/README.md`): a diff there means behaviour changed. Update their expectations only when the change is on purpose.
- Write tests in strict TypeScript. `npm run typecheck:tests` covers the tests, shared helpers and Playwright and Vitest configs. `npm run test:web` runs the Svelte component tests in Chromium.
- Run `npm run typecheck` for the server, shared engine, tests and interface. All projects must have zero errors. Svelte warnings also fail the check.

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

SillyTavern extensions and server plugins are not supported. Exports of browser and server modules, window globals, events and internal libraries can change freely. Leave those changes out of the list and avoid stubs or aliases for code outside this repository. Built-in features are part of the app, so update them along with the code they use.

## Unused in this repository is not the same as unused

Users' cards, presets and scripts refer to slash commands and macros by name, so one with no callers here can still be in use. Removing one belongs in the incompatibility list. The same goes for a migration: nothing in the repository calls it for current data, but removing it stops old files from being upgraded.
