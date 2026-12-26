<p align="center">
  <img src=".github/banner.webp" width="1280" alt="OniTavern. Kohaku, the oni mascot, raises a tankard beside the name.">
</p>

# OniTavern

OniTavern is a self-hosted web app for chatting with AI characters. It’s a fork of [SillyTavern](https://github.com/SillyTavern/SillyTavern) with a rebuilt interface for desktop and phone.

## Why choose OniTavern?

**Choose OniTavern** if you use Chat Completion and want the everyday controls together. Open **AI** beside your chat to switch models, pick a writing preset or change the reply length. On a phone, open **AI** from the chat menu. The launcher installs packages and builds the interface on first start, then skips both steps on unchanged restarts.

**Choose SillyTavern** if you rely on third-party extensions, server plugins, Text Completion, image generation, voice, expressions, translations or Android hosting.

[Quick start](#quick-start) · [Coming from SillyTavern](#coming-from-sillytavern)

<p align="center">
  <img src="https://raw.githubusercontent.com/kyaralabs/OniTavern/release/.github/chat.webp" width="78%" alt="OniTavern on desktop with the character list beside a chat with Seraphina.">
  <img src="https://raw.githubusercontent.com/kyaralabs/OniTavern/release/.github/ai-phone.webp" width="20%" alt="AI settings on a phone showing the connection, writing preset, reply limit, creativity and streaming.">
</p>

<details>
<summary>Compare the same chat and character list in SillyTavern 1.19.1</summary>

![SillyTavern with the same Seraphina greeting, draft and background. The character list is on the right.](https://raw.githubusercontent.com/kyaralabs/OniTavern/release/.github/sillytavern-1.19.1.webp)

</details>

|                    | SillyTavern 1.19.1                                                | OniTavern                                                                         |
| ------------------ | ----------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Navigation         | Separate panels for connections, response settings and formatting | Chats, Characters, AI, Lorebooks and Settings                                     |
| Local models       | Can run models for captions, expressions and embeddings           | Runs no models itself. Connect **Custom** to an OpenAI-compatible server you run. |
| Customization      | Extensions, server plugins and movable panels                     | Built-in Quick Replies, regex scripts, themes and custom CSS                      |
| Installed packages | 667                                                               | 514, including build tools                                                        |
| Median restart     | 1.50 s                                                            | 0.39 s                                                                            |

We compared both launchers on one Linux machine with Node.js 26.15.1 and npm 11.21.3, using [OniTavern at 79b8e03](https://github.com/kyaralabs/OniTavern/commit/79b8e035af7829eca67ec58f4006a928434e9020). We counted installed packages and timed nine warm starts per app with the same sample data and offline npm cache, from launch until the server began listening.

OniTavern is a work in progress. The interface is English only.

- **Available today** — Import and edit character cards, chat with groups, switch personas, link lorebooks, branch chats and restore backups.
- **No screen yet** — Account administration, settings snapshots, image generation, voice, expressions, captions, gallery, translations, Data Bank and vector management, the full Quick Reply editor, per-message prompt inspection and command help or autocomplete.
- **Automation** — Auto-continue, auto-swipe and automatic group replies are inactive. Quick Reply triggers still run. Saved vector retrieval settings work with supported embedding providers.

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
