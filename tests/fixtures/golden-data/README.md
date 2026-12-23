# Golden user data

A small SillyTavern user data folder, used to catch changes in how OniTavern loads and saves user data. It stays fixed: tests copy it, and never change it in place.

- `default-user/` is the user data folder. Some files are in old formats on purpose, so that the migrations run when the server starts.
- `imports/` holds files that are only imported, never stored: JSON cards, a CharX file and a BYAF file.
- `expected/` holds what the tests expect. Tests write these files when `UPDATE_GOLDEN=1` is set.

`tests/unit/golden-data.test.ts` starts the real server on a copy of `default-user/` and, through the HTTP API:

1. checks that startup changes only the files listed in `STARTUP_CHANGES` (the migrations), in the way stored in `expected/startup-changes.json`;
2. loads settings, characters, chats, groups, world info, presets, personas and secrets, and checks what comes back;
3. saves everything back, as the app does, and checks that only the changes listed in `ROUNDTRIP_CHANGES` appear (`expected/roundtrip-changes.json`);
4. imports each file in `imports/`, plus five of the PNG cards, and compares the stored card with `expected/imports/`.

The prompt snapshot tests in `tests/golden/` use the same folder. See `tests/golden/README.md`.

## What it covers

- Characters, all stored as PNG:
  - `Mira.png`: a V2 card with only a `chara` chunk. It has a system prompt, post-history instructions, example messages, an alternate greeting, an embedded lorebook, a linked world (`Lumen Atlas`), a depth prompt and an unknown extension field.
  - `Old Tom.png`: a V1 card (flat fields), with the old date format.
  - `Vela.png`: a V3 card with only a `ccv3` chunk. It has a nickname, creator notes in several languages, a source, group-only greetings and assets.
  - `Bram.png` and `Cora.png`: both chunks, as SillyTavern 1.19 writes them.
  - `Zoë.png`: a minimal V2 card with a non-ASCII name. It lacks most V2 fields, so the server refuses to save it back (it does the same in SillyTavern 1.19.1).
  - `Nell.png`: both chunks, on a picture as an image generator saves it: `gAMA`, `pHYs`, an `eXIf` chunk that asks for a rotation, and the generation `parameters` as text. It shows which chunks a save and an import keep, and that they turn the picture as the `eXIf` chunk asks.
  - `Flick.png`: an animated PNG of two frames, with the card and a comment before the animation chunks. The server stores an animated PNG without decoding it.
  - `Wren.png`: both chunks, on a picture in the form SillyTavern writes: 8-bit RGBA, with no chunk but the header, the picture data and the card. Most cards of a real user are in this form, or in the one this server writes, which also has a `pHYs` chunk and is RGB when the picture has no transparency: the server encodes every picture it is given. A save does not encode either form again.
  - A sprite (`characters/Mira/joy.png`) and a chat image (`user/images/Mira/sketch.png`).
- Imports: the same card as V1, V2 and V3 JSON; a CharX file with an icon, an emotion and a background; a BYAF file with two scenarios, lore, images and a background.
- Chats (JSONL):
  - Mira's main chat has chat metadata (author's note, chat lore, variables, integrity), swipes with `swipe_info`, reasoning, an image in the old `extra.image` format, a tool call and its result, a hidden message, saved translations in both directions (`display_text`) and of reasoning (`reasoning_display_text`), and a word replaced by a prompt-only regex.
  - `Mira - long logbook.jsonl` has 24 messages, enough to be trimmed in a small context.
  - Old Tom's chat is in the old format: numeric dates, `is_name`, no metadata header, a trailing newline.
- Groups: `1735689600000` (Harbour Watch) in the current format; `1650000000000` (Old Crew) in the old format, with `chat_metadata` and `past_metadata` in the group file. Startup moves those into the group chats.
- World info: `Lumen Atlas` has keyword, regex and constant entries at every position (before and after the character, author's note top and bottom, examples top and bottom, at depth with each role), secondary keys, a disabled entry, and case-sensitive, whole-word matching. `Old Atlas` is in the SillyTavern 1.9 format. `Harbour Rules` mixes a 1.20 filter with a 1.19 include list and covers a missing character, a persona, tags, and an entry without a position.
- Chat Completion presets: `Golden Preset` reorders the prompt sections and adds custom prompts; `Legacy 1.9` is in the SillyTavern 1.9 format, with `main_prompt`, `nsfw_prompt` and `jailbreak_prompt`.
- Personas: Ivy (description in the prompt) and Wren (description at depth 1, with a lorebook).
- `settings.json` has many changed options: Text Completion pointed at KoboldCpp (migrated in the browser), a removed tokenizer, reasoning, a start-reply-with prefill, stop strings, custom prompts with macros, world info settings, author's note defaults and a character note, a prompt-only regex, tags, and extension settings with sources that OniTavern removed.
- `secrets.json` is in the old flat format, with a NovelAI key (removed at startup) and a KoboldCpp key (copied to the Custom source). The values are placeholders, not keys.
- `content.log` lists all default content, so the server does not add it at startup.

## What it leaves out

- Multiple users and accounts, and the migration of the very old `public/` data layout.
- Themes, MovingUI layouts, backgrounds, vector storage, and sprites beyond one.
- YAML and Gradio imports.
- Most migrations that run in the browser, such as the move from Text Completion: the Vitest test uses only the HTTP API, and the prompt tests replace the connection settings with the mock provider. The prompt tests do load the rest of `settings.json` in the browser, and the `Legacy 1.9` preset.

## Where the files come from

All characters, chats, worlds and images were written for these tests. No card comes from a sharing site.

- `OpenAI Settings/Legacy 1.9.json` is `public/OpenAI Settings/Default.settings` from the SillyTavern 1.9.0 tag.
- `settings.json` and `OpenAI Settings/Golden Preset.json` were saved by SillyTavern 1.19.1 after the options were changed in it.

## Changing the data

Change a fixture only to cover something new; never to make a failing test pass. Then refresh what the tests expect, and review every change in `expected/` before committing:

```sh
UPDATE_GOLDEN=1 npx vitest run golden-data
npx playwright test --project golden --update-snapshots
```

Set `KEEP_GOLDEN_DATA=1` to keep the temporary copy of the data after the Vitest test, to look at what the server wrote.
