# TTS providers

Register each provider class in `ttsProviders` in `index.js`.

## Settings

- `settingsHtml` supplies the controls. The extension inserts them before calling `loadSettings(settingsObject)`.
- `loadSettings` restores the saved settings and connects the controls. Call `saveTtsProviderSettings()` after changes to save `settings` and the voice map in `extension_settings.tts[providerName]`.
- `onRefreshClick()` can reconnect before Reload rebuilds the voice map.
- `dispose()` can release resources when the user switches providers.

## Voices and speech

- `fetchTtsVoiceObjects()` returns the available voices. The extension shows errors in the TTS settings if this fails while building the voice map.
- `getVoice(voiceName)` returns one of those voices. Each voice has a `name` for the dropdown and saved map, a `voice_id` for generation, and optionally a `lang` and `preview_url`.
- `previewTtsVoice(voiceId)` can play a sample when there is no `preview_url`.
- `separator` can override the pause between blocks when narrating only quoted text.
- `generateTts(text, voiceId, voiceMapKey)` returns a response with an `audio/*` content type. The optional third argument identifies the character and, for multi-voice narration, the segment type.
