<p align="center">
  <img src=".github/banner.webp" width="1280" alt="OniTavern. Kohaku, the oni mascot, raises a tankard beside the name.">
</p>

# OniTavern

A streamlined, modernised, API-first fork of [SillyTavern](https://github.com/SillyTavern/SillyTavern) with a cleaner UI and less legacy, built to be easy to host.

> [!NOTE]
> OniTavern is a work in progress for now. It works today, but expect changes: more legacy features will be removed over time. It is based on SillyTavern 1.19.1 with selected fixes, data formats and provider updates through 1.20.1. Check the incompatibilities below before you switch from SillyTavern.
>
> The Svelte interface at `/` (usually <http://localhost:8000/>) replaces the old interface. Existing bookmarks to `/old` and `/next` redirect here. Your files stay in place. Check the [features without a screen](.github/INCOMPATIBILITIES.md#browser-interface) before updating.

## Requirements

- [Node.js](https://nodejs.org/) 26.13.0 or newer, which includes npm. Bun and Deno are not supported.
- [Git](https://git-scm.com/), optional, to update with `git pull` (see `Update-Instructions.txt`).

Run `./start.sh` on Linux or macOS, or `Start.bat` on Windows. From a source checkout, the launcher installs the build tools and builds the interface on first start and when it changes. If you use `npm start` directly, run `npm ci` and `npm run build:web` first. The release ZIP and Docker image include the built interface.

With Docker you can skip installing Node.js and Git. Run `docker compose up` in the `docker` folder.

Hosting on Android, including through Termux, is not supported. Run OniTavern on a computer or server, and reach it from your phone's browser.

## Incompatibilities with SillyTavern

- SillyTavern extensions and server plugins no longer load, and the extension installer is gone (see below). So are the options that needed them: the WebLLM sources, Fandom, MediaWiki and Office document import, and the video conversion of backgrounds.
- AI Horde, NovelAI, KoboldAI Classic and the SillyTavern Extras API are no longer supported. Saved settings that use them switch to a supported API when they load.
- The disabled CometAPI chat source is gone. Old connections stay offline until you choose another source. Saved keys and models are kept.
- The old interface is gone. Account administration, settings snapshots, image generation, voice, expressions, captions, gallery, automatic replies, Data Bank and vector management, the full Quick Reply editor, per-message prompt inspection, command help and autocomplete have no screen for now. The interface is English only. Saved chats, files and settings remain available to the features that use them.
- Import standalone lorebooks from files. Renaming a character leaves its file and chat folder alone. Crop portraits before importing them. Use the standard sliders and open images directly instead of Mad Lab and hover zoom.
- Text Completion is gone; OniTavern only uses Chat Completion. Saved Text Completion settings, keys and connection profiles switch to the Chat Completion source that reaches the same server, usually the Custom (OpenAI-compatible) source. Text Completion presets, samplers, CFG and banned tokens are no longer used.
- The browser estimates token counts. Server tokenizers, Token Padding and Chat Completion logit bias are gone.
- Most requests are limited to 8 MiB. Larger saves, imports and attachments have their own limits. Only upload endpoints accept multipart files.
- The context template, instruct template and system prompt of the Advanced Formatting panel are gone, with their slash commands. Their macros, such as `{{systemPrompt}}` and `{{chatStart}}`, now return an empty string, also in Chat Completion prompts.
- All cards, presets and scripts use the same macro engine. Check nested macros, escaped braces and the order of variable updates in older scripts.
- The built-in Chat Translation extension and `/translate` are gone. Old chats keep showing their saved translations.
- Data Maid (Clean-Up) and lifetime statistics are gone for now. Existing files stay in place. Message timers and token estimates still work.
- The Asset Marketplace is gone. Import characters from a file or a link. Installed cards and media remain available.
- MovingUI and saved panel layouts are gone. Use the sidebar or phone menu.
- The interface loads saved themes and custom CSS. Some selectors have changed. Open `/?no-css#settings` to edit styles without applying them.
- The Data Bank's YouTube source and `/yt-script` are gone. Paste a transcript into Notepad or attach a file. Existing attachments stay available.
- The deprecated `/qrset` slash command is gone.
- Settings saved by SillyTavern before 1.9 are no longer upgraded.
- Reverse proxies must forward the HTML pages and `/_app/*` to the server for browser caching across updates.
- The Docker Compose service and container are named `onitavern`, and the image is built from this repository.
- The global `sillytavern` command is gone. Use the launcher from a clone or run with Docker.
- Node.js 26.13.0 or newer is required, and the Bun and Deno start scripts are gone.
- The Electron desktop wrapper is gone.
- Hosting on Android, including through Termux, is not supported.
- Standalone web search, speech recognition and several unused utility endpoints are gone. Save your SerpApi, Serper and Tavily keys before upgrading. Chat providers still offer their own web search.
- The CORS proxy, the Edge and Google Translate TTS providers and the redirects from SillyTavern's pre-`/api` endpoint addresses are gone.
- OniTavern no longer runs machine learning models itself: the local models of Character Expressions, Image Captioning and Vector Storage are gone, and so are the System, Kokoro and SpeechT5 voices of text to speech. Saved Vector Storage connections can still use an API or a model server you run.
- `UpdateAndStart.bat`, `UpdateForkAndStart.bat` and `Remote-Link.cmd` are gone; update with `git pull`, and set up your own tunnel or reverse proxy for remote access.

See [the full list](.github/INCOMPATIBILITIES.md) for every removed slash command, macro, endpoint and setting, and what to use instead.

## Extensions and server plugins

OniTavern does not support SillyTavern extensions or server plugins, and does not load them. It has no extension installer, and ignores the `plugins` folder and the extension folders of SillyTavern. Chat still uses saved Vector Storage settings.

## SillyTavern resources

Most of SillyTavern's documentation still applies to OniTavern. Its support channels are for SillyTavern itself.

- GitHub: <https://github.com/SillyTavern/SillyTavern>
- Docs: <https://docs.sillytavern.app/>
- Discord: <https://discord.gg/sillytavern>
- Reddit: <https://reddit.com/r/SillyTavernAI>

## License and credits

AGPL-3.0, the same as SillyTavern. See [LICENSE](LICENSE).

- [SillyTavern](https://github.com/SillyTavern/SillyTavern) by [its contributors](https://github.com/SillyTavern/SillyTavern/graphs/contributors): AGPL-3.0 License
- [TavernAI](https://github.com/TavernAI/TavernAI-v1) 1.2.8 by Humi: MIT License
- Portions of CncAnon's TavernAITurbo mod used with permission
- Visual Novel Mode inspired by the work of PepperTaco (<https://github.com/peppertaco/Tavern/>)
- Lexer/Parser by Chevrotain (Apache-2.0 license) <https://github.com/chevrotain/chevrotain>
- Icon theme by Font Awesome <https://fontawesome.com> (Icons: CC BY 4.0, Fonts: SIL OFL 1.1, Code: MIT License)
- Default content by @OtisAlejandro (Seraphina character and lorebook) and @kallmeflocc (10K Discord Users Celebratory Background)
- Docker guide by [@mrguymiah](https://github.com/mrguymiah) and [@Bronya-Rand](https://github.com/Bronya-Rand)

Kohaku, the mascot, and the rest of the project's art and 3D models live in [onitavern-assets](https://github.com/kyaralabs/onitavern-assets).
