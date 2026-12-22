# Prompt and scripting snapshots

`prompts.e2e.js` drives the real app in Chromium, sends a message, and compares the exact request body that the Chat Completion provider receives with a stored snapshot: one JSON file per scenario in `__snapshots__/`. A change in how the app builds prompts shows up as a diff in those files.

The tests run in the `golden` Playwright project. Each worker starts its own server on a copy of the golden user data in `tests/fixtures/golden-data/default-user/` (see its README), and its own mock provider (`tests/util/mock-server.js`), reached through the Custom (OpenAI-compatible) source. See `tests/util/e2e-fixtures.js`.

The scenarios describe the chat to open and the message to send. Keep page selectors and browser module imports in `legacy-actions.js` so another interface can run the same scenarios against the same snapshots.

## Scenarios

| Snapshot                               | What it covers                                                                                                      |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `plain-chat`                           | Default prompts, no persona, no author's note                                                                       |
| `character-system-prompt-and-examples` | Character system prompt, post-history instructions, example messages, depth prompt, custom prompts                  |
| `world-info-positions-and-depths`      | Keyword, regex and constant entries at every position and at several depths and roles; a disabled entry stays out   |
| `authors-note-and-chat-history`        | Author's note at depth, chat lore, variables, swipes, reasoning, a tool call, a hidden message, a prompt-only regex |
| `persona-description-at-depth`         | A persona described at depth 1, with its own lorebook                                                               |
| `group-chat`                           | A group with two members: two requests                                                                              |
| `macros-in-prompts`                    | Both macro engines share this snapshot of the message, custom prompts and post-history instructions                 |
| `preset-reordered-sections`            | A preset that moves the prompt sections around                                                                      |
| `preset-legacy-1.9`                    | A SillyTavern 1.9 preset, migrated when it loads                                                                    |
| `history-trimmed-to-context`           | A context too small for the chat: examples and old messages are dropped                                             |

## Scripting and imported settings

`scripting.e2e.js` starts the app with each saved macro engine setting, first with all built-ins enabled and then with them disabled. The text snapshots list the names registered in both runs under `[core]` and the additional names under `[built-ins]`. An arrow points from an alias to the name it resolves to. Both engines use `commands.txt`. The legacy macro registry lists only registrations, so the tests also exercise regex replacements, command results and changes to chat variables.

A separate case loads the golden user's original Text Completion connection pointed at the mock and checks the migrated settings on disk, including the saved choice of engine and an unrecognized field.

## How the output stays the same on every run

- **Time.** Each page's clock starts at `FIXED_NOW` (`page.clock.setSystemTime`), so `{{isodate}}`, `{{time}}` and message dates do not change. The clock keeps running from there: a frozen clock would stop every debounced function, and generation would never finish. The page uses the `UTC` time zone and the `en-US` locale, and the server runs with `TZ=UTC`.
- **Randomness.** An init script replaces `Math.random` with a seeded generator (mulberry32), so the same values come out in the same order. The `{{random}}` macro in the fixture has two identical options anyway.
- **Data.** Before each test, `restoreGoldenData` puts back the chats, groups, worlds, presets and personas, and writes `settings.json` again, so no test sees what an earlier one saved.
- **Requests.** Streaming is off, and the mock answers with the last message of the prompt, so its reply depends only on the request. Auto-swipe is off, because it has no retry limit (a product bug), and the summarize extension does not summarize on its own, because its request would race the one under test. Image generation is turned off, so it does not poll a Stable Diffusion server. The test waits for the expected number of requests and for generation to end, then checks that no other request arrived.
- **Order.** Each Playwright worker has its own server, data root and mock provider, so the scenarios run in parallel.

## Updating the snapshots

For an intentional change, update only the affected suite and review the diff before committing. Run again without `--update-snapshots` to check that both engines agree on shared files.

```sh
npx playwright test prompts.e2e.js --project=golden --update-snapshots
npx playwright test scripting.e2e.js --project=golden --update-snapshots
```

To add a scenario, add an entry to `scenarios` in `prompts.e2e.js`. Use data in the golden folder, or add it there and update the expectations of `tests/unit/golden-data.test.js` too.
