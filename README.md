<p align="center">
  <img src=".github/banner.webp" width="1280" alt="OniTavern. Kohaku, the oni mascot, raises a tankard beside the name.">
</p>

# OniTavern

OniTavern is a self-hosted web app for chatting with AI characters. It’s a fork of [SillyTavern](https://github.com/SillyTavern/SillyTavern) with a rebuilt interface for desktop and phone.

[Based on SillyTavern 1.20.2](https://github.com/SillyTavern/SillyTavern/releases/tag/1.20.2) · [Compatibility notes](.github/INCOMPATIBILITIES.md)

## Why choose OniTavern?

**Five drawers, one at a time.** Change models, presets and reply length in **AI**.

**One row on mobile.** Tap the title for chats or **Menu → AI** for writing controls.

**Smaller local Docker image.** We measured 400 MiB against SillyTavern’s 856 MiB. The launcher installs and builds automatically.

**Bring your library.** Try a copy of SillyTavern’s `data` folder. [Tests](https://github.com/kyaralabs/OniTavern/blob/release/tests/fixtures/golden-data/README.md) load and save seven sample chats, flagging unexpected changes.

**Choose SillyTavern** if you need third-party extensions, server plugins, Text Completion, image generation, voice, expressions, translations or Android hosting.

[Quick start](#quick-start) · [Coming from SillyTavern](#coming-from-sillytavern)

### Same chat on desktop

**OniTavern** · [5d1a3ab](https://github.com/kyaralabs/OniTavern/commit/5d1a3abce258337855d75f3fbddd56f4e9c321a3)

![Chats, Characters, AI, Lorebooks and Settings beside the conversation.](https://raw.githubusercontent.com/kyaralabs/OniTavern/release/.github/chat.webp)

**SillyTavern 1.20.1**

![Nine panel icons above the same conversation.](https://raw.githubusercontent.com/kyaralabs/OniTavern/release/.github/sillytavern-1.20.1.webp)

### OniTavern on mobile

<p align="center">
  <img src="https://raw.githubusercontent.com/kyaralabs/OniTavern/release/.github/chat-phone.webp" width="330" alt="Menu and chat title above the conversation.">
  <img src="https://raw.githubusercontent.com/kyaralabs/OniTavern/release/.github/ai-phone.webp" width="330" alt="AI drawer with connection, preset, reply limit, creativity and streaming.">
</p>

|                            | OniTavern                     | SillyTavern 1.20.1                                     |
| -------------------------- | ----------------------------- | ------------------------------------------------------ |
| Desktop                    | Five side drawers             | Nine top panels                                        |
| Phone                      | Title and menu                | Top icon bar                                           |
| Compose hosting            | One image, no built-in models | One image, optional local caption and embedding models |
| Extensions and plugins     | Built-in features only        | Third-party support                                    |
| Image generation and voice | No screen yet                 | Available                                              |
| Installed packages         | 521 including build tools     | 679                                                    |
| Fresh install              | 310 MiB                       | 380 MiB                                                |
| Local Docker image size    | 400 MiB                       | 856 MiB                                                |
| Median restart             | 0.39 s                        | 1.58 s                                                 |

One Linux x64 host, Node.js 26.15.1, npm 11.21.3. Extension updates and model downloads disabled. After first launch we counted `node_modules/.package-lock.json` entries and measured apparent size excluding `.git`. We timed nine warm restarts each from launch until listening with identical sample data and offline npm.

OniTavern is a work in progress. The interface is English only.

- **Available today** — Character editing, groups, personas, lorebooks, branches and backup restore.
- **No screen yet** — Account administration, settings snapshots, captions, gallery, translations, Data Bank, vector management, full Quick Reply editing, per-message prompt inspection and command help or autocomplete.
- **Automation** — Quick Reply triggers run. Saved vector retrieval needs a supported provider. Auto-continue, auto-swipe and automatic group replies are inactive.

## Coming from SillyTavern

**Stop SillyTavern and use a copy of its `data` folder.** Your characters, chats, lorebooks, Chat Completion presets, Quick Replies and regex scripts carry over. Back up keys for retired services such as SerpApi, Serper and Tavily. Startup removes them.

- **AI** — Some connections migrate automatically. AI Horde, NovelAI, KoboldAI Classic, Extras and CometAPI are gone. Token counts are estimates. Old formatting templates, Text Completion presets, token padding and logit bias no longer apply.
- **Scripts and settings** — Most slash commands and macros keep their names. Check older scripts and custom CSS for changed commands, macro expansion and selectors. Settings from before 1.9 no longer migrate.
- **Interface** — Saved panel layouts, hover zoom, Mad Lab sliders and the portrait cropper are gone. Crop pictures before uploading. Import standalone lorebooks from files. Renaming a character leaves its filename and chat folder alone.
- **Tools** — The marketplace, clean-up tool, lifetime statistics, standalone web search, speech recognition, YouTube transcripts, wiki and Office imports and background video conversion are gone.
- **Hosting** — The desktop wrapper, global command, update and tunnel scripts, CORS proxy and old API redirects are gone. Most requests have an 8 MiB limit. Forward pages, callbacks and `/_app/ui/*` through reverse proxies.

See [all incompatibilities and alternatives](.github/INCOMPATIBILITIES.md).

## Quick start

Get the source with [Git](https://git-scm.com/) and choose one way to start.

```sh
git clone --depth 1 https://github.com/kyaralabs/OniTavern.git
cd OniTavern
```

### Launcher

Install [Node.js](https://nodejs.org/) 26.13.0 or newer with npm. Bun and Deno are unsupported.

- **Linux or macOS** — Run `./start.sh`.
- **Windows** — Double-click `Start.bat`.

### Docker Compose

Compose builds the image locally and starts the `onitavern` service. You can skip installing Node.js.

```sh
cd docker
docker compose up --build -d
```

If you get a **403**, stay in the `docker` folder. Check `docker compose logs` for your blocked IP. Add it to the `whitelist` in `config/config.yaml`, then run `docker compose restart`.

### From source without the launcher

With the same Node.js version, run these commands from the project root.

```sh
npm ci
npm run build:web
npm start
```

### Start a chat

Open <http://127.0.0.1:8000/>. Enter a persona name and choose **Set up AI**. Pick a provider, add any required key and choose a model if listed. Select **Save and continue**. If prompted to fetch models, use **Check connection**, choose a model and save again. Pick a character to start chatting.

## Data and updates

Your files live in `data/default-user/` and server settings in `config.yaml`. With Compose, use `docker/data/` and `docker/config/config.yaml`.

Stop the server, back up the data folder and configuration, run `git pull` and repeat your startup steps.

## Use a phone

Hosting on Android, including through Termux, is not supported.

On the same Wi-Fi, add the phone’s local IP under `whitelist` in the server configuration. Set `listen: true` unless you use Compose. Restart and open the computer’s address on your phone, for example `http://192.168.1.20:8000/`.

## Help and contributing

Use [this repository’s issues](https://github.com/kyaralabs/OniTavern/issues) for help, bugs and suggestions. Most [SillyTavern documentation](https://docs.sillytavern.app/) still applies. Its support channels are for SillyTavern.

For contributions, see the [project guidelines](https://github.com/kyaralabs/OniTavern/blob/release/AGENTS.md) and [test guide](https://github.com/kyaralabs/OniTavern/blob/release/tests/README.md).

## Credits and license

OniTavern is built on [SillyTavern](https://github.com/SillyTavern/SillyTavern) and licensed under [AGPL-3.0](LICENSE).

<details>
<summary>Contributors and acknowledgments</summary>

- [SillyTavern](https://github.com/SillyTavern/SillyTavern) by [its contributors](https://github.com/SillyTavern/SillyTavern/graphs/contributors): AGPL-3.0 License
- [TavernAI](https://github.com/TavernAI/TavernAI-v1) 1.2.8 by Humi: MIT License
- Portions of CncAnon's TavernAITurbo mod used with permission
- Visual Novel Mode inspired by the work of PepperTaco (<https://github.com/peppertaco/Tavern/>)
- Lexer/Parser by Chevrotain (Apache-2.0 license) <https://github.com/chevrotain/chevrotain>
- Icon theme by Font Awesome <https://fontawesome.com> (Icons: CC BY 4.0, Fonts: SIL OFL 1.1, Code: MIT License)
- Default content by @OtisAlejandro (Seraphina character and lorebook) and @kallmeflocc (10K Discord Users Celebratory Background)
- Docker guide by [@mrguymiah](https://github.com/mrguymiah) and [@Bronya-Rand](https://github.com/Bronya-Rand)

</details>

Kohaku, the mascot, and the rest of the project's art and 3D models live in [onitavern-assets](https://github.com/kyaralabs/onitavern-assets).
