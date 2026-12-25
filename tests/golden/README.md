# Prompt, generation and scripting snapshots

`prompts.e2e.ts` drives the real app in Chromium, sends a message, and compares the exact request body that the Chat Completion provider receives with a stored snapshot: one JSON file per scenario in `__snapshots__/`. A change in how the app builds prompts shows up as a diff in those files.

The tests run in the `golden` Playwright project. Each worker starts its own server on a copy of the golden user data in `tests/fixtures/golden-data/default-user/` (see its README), and its own mock provider (`tests/util/mock-server.ts`), reached through the Custom (OpenAI-compatible) source or a saved OpenAI proxy. See `tests/util/e2e-fixtures.ts`.

The old interface at `/old` runs each browser snapshot twice against one recording. The native run loads the versioned browser modules. The Vite run builds the shared engine modules in memory with the `web/` production configuration and serves them at those same URLs. It checks that the page loaded every entry.

The production Svelte build at `/` uses the same recordings. Through the character picker it starts a fresh chat with Vela for `plain-chat` and with Mira for `character-system-prompt-and-examples` and `world-info-positions-and-depths`. The latter two check Mira’s linked lorebook. For `group-chat`, Bram answers first and Cora’s request includes his answer. `group-joined` checks the combined card text and the difference between the full roster and the members allowed to reply. It reopens saved chats for `macros-in-prompts`, `history-trimmed-to-context`, `continue-edited-reply`, `continue-with-prefill`, `impersonate` and `inline-images`.

In `persona-description-at-depth` the Svelte interface opens Vela’s saved chat and switches from Ivy to Wren. The request checks the updated greeting, Wren’s description and the linked lorebook. A separate test restores a profile whose picture is already on disk, locks it to that chat, switches temporarily and checks that the lock overrides the default after a reload.

A separate test sends a text file and an image together, checks the provider request and reloads the saved message. The `generation-stop` phone test stops a live stream, reloads the saved partial reply and reopens it at `/old`. Keep the two sets of page actions in `legacy-actions.js` and `preview-actions.ts`.

## Scenarios

| Snapshot                               | What it covers                                                                                                      |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `plain-chat`                           | Default prompts, no persona, no author's note                                                                       |
| `openai-proxy`                         | A saved proxy, the OpenAI model in `{{model}}`, reasoning effort and the completion token limit                     |
| `custom-request`                       | Single-message mode, macros in a custom header and body, a temperature override and excluded fields                 |
| `character-system-prompt-and-examples` | Character system prompt, post-history instructions, example messages, depth prompt, custom prompts                  |
| `world-info-positions-and-depths`      | Keyword, regex and constant entries at every position and at several depths and roles; a disabled entry stays out   |
| `authors-note-and-chat-history`        | Author's note at depth, chat lore, variables, swipes, reasoning, a tool call, a hidden message, a prompt-only regex |
| `post-process-*`                       | Merge, semi-strict and strict with and without tools, and single-message mode with a historical tool exchange       |
| `persona-description-at-depth`         | A persona described at depth 1, with its own lorebook                                                               |
| `group-chat`                           | A group with two members: two requests                                                                              |
| `macros-in-prompts`                    | Macros in the message, custom prompts and post-history instructions                                                 |
| `continue-edited-reply`                | Continue an edited reply with a second speaker's line, including the edited text in the nudge                       |
| `continue-with-prefill`                | Continue with a named assistant turn as prefill                                                                     |
| `impersonate`                          | Reply as the user, including the impersonation instruction                                                          |
| `inline-images`                        | Skip a missing attachment and embed the next image alongside the text                                               |
| `preset-reordered-sections`            | A preset that moves the prompt sections around                                                                      |
| `preset-legacy-1.9`                    | A SillyTavern 1.9 preset, migrated when it loads                                                                    |
| `history-trimmed-to-context`           | A context too small for the chat: examples and old messages are dropped                                             |

In `vectors.e2e.ts`, a local mock supplies embeddings to the real index. `vector-retrieval.json` checks the saved script results, all three Data Bank scopes, a disabled file, an attachment excerpt, chat recall and two paths into World Info. `vector-summary.json` checks the summary and chat requests and the messages indexed after the reply.

## Generation actions and hooks

`generation-actions.json` records a send, swipe and regeneration, then Continue after an edit in both interfaces. A prompt-only regex changes what the provider sees. The saved reply keeps the edited source. Continuing a hidden reply sends no request. At `/`, hiding the last reply also disables Regenerate. `generation-stop.json` checks the provider disconnect and the partial reply saved on Stop.

`generation-hooks.json` follows a quiet request through the ordered interceptors, Author's Note, World Info, persona, asynchronous filters and both mutable prompt events. It records when the context marker changes. `generation-preview.json` covers immediate and deferred cancellation, then a dry run with attachment titles that leaves the marker alone.

`summaries.e2e.ts` compares saved summaries and provider requests across all three runs. `summary-command.json` records `/summarize` while automatic updates are paused. Summarizing an excerpt returns text without replacing the chat’s `{{summary}}`. Regenerating the reply keeps the new summary in the prompt. In `summary-automatic.json`, the saved summary activates lore. A raw update limited to one message saves the new summary on that message and keeps the previous one.

## World Info

`world-info.e2e.ts` runs the 1.20 character, tag and persona filter alongside a legacy include list in both interfaces. The provider request in `world-info-filters-and-outlets.json` shows where an entry with no position lands and the order in which two entries expand in the same outlet.

`world-info-links.json` combines global, persona, primary and additional books. A book selected in several places contributes only once.

`authors-note-and-lore.json` follows two turns in Vela’s chat. The first request skips the note. On the second, the character note precedes the chat note, whose key activates a lore entry below both. All three share one assistant message at depth 1.

`world-info-scans.json` captures recursion and budget overflow, then follows delay, sticky and cooldown effects through a dry run, a retry and a chat switch during loading. The last scan updates the chat that started it.

## Models and provider requests

`generation.e2e.ts` selects a model for each of the 25 active Chat Completion sources in both builds. It records the slider limits, input budget and media support in `model-limits.json` and intercepts the browser's exact generation POST bodies in `generation-parameters.json`. This includes the OpenRouter website choice, which sends a null model. Another 13 cases in `model-overrides.json` check model-specific changes such as omitted sampling parameters, reasoning effort and image filtering.

`tests/unit/chat-completions.test.ts` replays the recorded browser requests through the Hono generation route with a mocked upstream fetch. It compares the outgoing JSON with `provider-bodies.json`. Both request snapshots preserve field order and omissions. No live provider is needed.

## Streaming

`streaming.e2e.ts` feeds the chat and connection profile readers one byte at a time, splitting UTF-8 characters and event boundaries. `stream-pieces.json` captures each result as it arrives, before later events can change the same arrays or state. It covers reasoning, images, tool calls, signatures, token probabilities, swipes, smooth streaming, Stop and errors after output.

`stream-retry.json` records both requests received by the mock provider when a context error arrives before the first piece. The retry drops older history and keeps the expanded message. The streaming journeys also check cancellation at the provider and the saved partial reply.

## Scripting and imported settings

`tools.e2e.ts` compares registration, direct invocation, closure arguments, variables and provider requests across native, Vite and the Svelte interface. It records both a separate tool result and a streamed call saved on a swipe. `media-macros.e2e.ts` checks saved image prefixes and expression labels in scripts and prompts.

`command-parser.json` records quoted and escaped arguments, repeated names, aliases, pipe injection, nested closures, a parent variable change, a break and the location of a parser error. Its test commands only record arguments and update the enclosing scope.

`command-variables.json` records the pipe after each script and both variable maps at the end. Native, Vite and the Svelte command host run the same scripts. The fixture leaves out the scene rules prompt because the old page can preview it in the background and write an unrelated variable. A separate composer test fails a settings save, retries it and checks both scopes after reloading the chat.

`command-appearance.json` records the theme name, CSS switches, display modes and temporary variables set on the chat and background. The same script runs on the original page, with Vite and in the Svelte interface.

`command-backgrounds.json` records the global name, chat lock, saved variables, generated theme and both complete `/autobg` requests. Native, Vite and the Svelte interface use reduced motion so `/bgcol` samples the selected image after a switch.

`command-quick-replies.e2e.ts` checks indexed and named replies, arguments, imported closures, aliases and saved links. `quick-reply-triggers.e2e.ts` compares the variables and complete requests for a user message that changes lore, World Info activation and a three-speaker turn with both a scripted handoff and an empty-message fallback. Both run on the native page, Vite and the Svelte interface.

`command-chat.e2e.ts` runs the same scripts through both old engine builds and the Svelte composer. `command-chat.json` covers message edits, visibility and swipes. `command-details.json` covers Author’s Note, reasoning and token commands. `command-generation.json` and `command-ask.json` also compare complete provider requests for quiet, raw, triggered and guest replies. The guest’s own chat must stay unchanged.

`command-navigation.e2e.ts` checks what a script saves in the parent and checkpoint, how a newly bound lorebook and its timed effects behave, and how toggling a built-in affects the next macro. It compares only the two named files because opening the original page can create a separate timestamped chat. `command-dialogs.e2e.ts` records choices, cancellations and loader callbacks. `command-people.e2e.ts` checks card, tag, persona and member changes. `command-connection.e2e.ts` compares profile changes and the full independent streaming request. All four run against native, Vite and `/`.

`scripting.e2e.ts` starts the app first with all built-ins enabled and then with them disabled. The text snapshots list the names registered in both runs under `[core]` and the additional names under `[built-ins]`. An arrow points from an alias to the name it resolves to. The tests also exercise character and group macros, command results and changes to chat variables.

`macro-behavior.json` captures the core macros in registration order with the source names shown in the macro browser. It records seeded picks before and after a reroll, one-shot `{{original}}` expansion, dynamic macros, local and global variable changes, and warnings with their positions.

`regex-behavior.json` records how global, preset and character scripts combine as permissions change. It covers named and numbered captures, macro substitution, `/regex`, edits and the exact provider request. A hidden message and its preceding visible reply both have display depth one because only the later visible message counts.

A separate native case loads the golden user's original Text Completion connection pointed at the mock and checks the migrated settings on disk, including removal of the old engine switch and preservation of an unrecognized field.

## How the output stays the same on every run

- **Time.** Each page's clock starts at `FIXED_NOW` (`page.clock.setSystemTime`), so `{{isodate}}`, `{{time}}` and message dates do not change. The clock keeps running from there: a frozen clock would stop every debounced function, and generation would never finish. The page uses the `UTC` time zone and the `en-US` locale, and the server runs with `TZ=UTC`.
- **Randomness.** An init script replaces `Math.random` with a seeded generator (mulberry32), so the same values come out in the same order. The `{{random}}` macro in the fixture has two identical options anyway.
- **Data.** Before each test, `restoreGoldenData` puts back character cards, chats, groups, worlds, presets, Quick Replies, themes and personas, and writes `settings.json` again, so no test sees what an earlier one saved.
- **Requests.** The prompt scenarios turn streaming off and the mock answers with the last message of the prompt, so its reply depends only on the request. Auto-swipe is off, because it has no retry limit (a product bug), and the summarize extension does not summarize on its own, because its request would race the one under test. Image generation is turned off, so it does not poll a Stable Diffusion server. The test waits for the expected number of requests and for generation to end, then checks that no other request arrived.
- **Order.** Each Playwright worker has its own server, data root and mock provider, so the scenarios run in parallel.

## Updating the snapshots

For an intentional change, update only the affected suite and review the diff before committing. Record changes from the native run only. Run again without `--update-snapshots` to verify all three runs against the same files.

```sh
npx playwright test prompts.e2e.ts --project=golden --grep native --update-snapshots
npx playwright test prompts.e2e.ts --project=golden
npx playwright test generation.e2e.ts --project=golden --grep native --update-snapshots
npx playwright test generation.e2e.ts --project=golden
npx playwright test streaming.e2e.ts --project=golden --grep native --update-snapshots
npx playwright test streaming.e2e.ts --project=golden
npx playwright test scripting.e2e.ts --project=golden --grep native --update-snapshots
npx playwright test scripting.e2e.ts --project=golden
```

Check the provider bodies after a browser request change. Use `--update` only if the outgoing request should change too.

```sh
npx vitest run tests/unit/chat-completions.test.ts -t 'provider request bodies'
```

To add a scenario, add an entry to `scenarios` in `prompts.e2e.ts`. Use data in the golden folder, or add it there and update the expectations of `tests/unit/golden-data.test.ts` too.
