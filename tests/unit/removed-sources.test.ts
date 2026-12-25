import { describe, expect, test } from 'vitest';
import {
    migrateCaptionSource,
    migrateExpressionsApi,
    migrateExpressionSettings,
    restoreImageSeed,
    migrateSpeechRecognitionSettings,
    migrateTranslationSettings,
    migrateTtsProvider,
    migrateVectorsSource,
} from '#shared/removed-sources.ts';

test.each([
    ['None', false],
    ['Whisper', true],
])('speech recognition with provider %s is retired once without changing narration', (currentProvider, notice) => {
    const tts = { currentProvider: 'ElevenLabs' };
    const settings = { speech_recognition: { currentProvider, messageMode: 'append' }, tts };
    expect(migrateSpeechRecognitionSettings(settings)).toEqual({ changed: true, notice });
    expect(settings).toEqual({ tts });
    expect(migrateSpeechRecognitionSettings(settings)).toEqual({ changed: false, notice: false });
});

describe('migrateTranslationSettings', () => {
    test.each([
        ['none', false],
        ['inputs', true],
        ['responses', true],
        ['both', true],
        ['unknown', false],
        [undefined, false],
    ])('saved mode %s', (auto_mode, notice) => {
        const settings = {
            translate: { auto_mode, provider: 'google' },
            expressions: { api: 2, translate: true },
            tts: { currentProvider: 'ElevenLabs', narrate_translated_only: true },
            vectors: { source: 'ollama', translate_files: false },
        };
        expect(migrateTranslationSettings(settings)).toEqual({ changed: true, notice });
        expect(settings).toEqual({
            expressions: { api: 2 },
            tts: { currentProvider: 'ElevenLabs' },
            vectors: { source: 'ollama' },
        });
        expect(migrateTranslationSettings(settings)).toEqual({ changed: false, notice: false });
    });

    test('a fresh install needs no save or notice', () => {
        expect(migrateTranslationSettings({})).toEqual({ changed: false, notice: false });
    });
});

test('expression and image settings are upgraded only when their features load', () => {
    const expressions = { api: 2, fallback_expression: 'joy', showDefault: true, allowMultiple: false };
    expect(migrateExpressionSettings(expressions)).toEqual({ changed: true, notice: false });
    expect(expressions).toMatchObject({ showDefault: false, promptType: 'raw', allowMultiple: false });
    expect(migrateExpressionSettings(expressions)).toEqual({ changed: false, notice: false });
    const image = { seed: -1, original_seed: '0' };
    restoreImageSeed(image);
    expect(image).toEqual({ seed: '0' });
});

describe('migrateExpressionsApi', () => {
    test.each([
        ['no saved API', {}, { api: 99 }, true, false],
        ['the Main API', { api: 2 }, { api: 2 }, false, false],
        ['the local classifier', { api: 0 }, { api: 99 }, true, true],
        ['the local classifier saved as a string', { api: '0' }, { api: 99 }, true, true],
        ['the Extras API', { api: 1 }, { api: 99 }, true, true],
        ['the Extras API saved as a string', { api: '1' }, { api: 99 }, true, true],
        ['the WebLLM extension', { api: 3 }, { api: 99 }, true, true],
        ['the WebLLM extension saved as a string', { api: '3' }, { api: 99 }, true, true],
        ['the old local flag, on', { local: true }, { api: 99 }, true, true],
        ['the old local flag, off', { local: false }, { api: 99 }, true, false],
        ['the old local flag, off, with an API', { api: 2, local: false }, { api: 2 }, true, false],
        ['an empty string, which is not the local classifier', { api: '' }, { api: '' }, false, false],
        ['null, which is not the local classifier', { api: null }, { api: null }, false, false],
    ])('%s', (_, saved, expected, changed, notice) => {
        const expressions = structuredClone(saved);
        expect(migrateExpressionsApi(expressions)).toEqual({ changed, notice });
        expect(expressions).toEqual(expected);
        expect(migrateExpressionsApi(expressions)).toEqual({ changed: false, notice: false });
    });
});

describe('migrateCaptionSource', () => {
    test('a saved Google caption model can migrate without a source selector', () => {
        const caption = { multimodal_api: 'google', multimodal_model: 'gemini-3.1-flash-image-preview' };
        expect(migrateCaptionSource(caption, { keepApi: false }).changed).toBe(true);
        expect(caption.multimodal_model).toBe('gemini-3.1-flash-image');
    });
    const local = { source: 'local', multimodal_api: 'openai', auto_mode: true };
    test.each([
        ['nothing saved', {}, false, {}, false, false],
        [
            'the multimodal source',
            { source: 'multimodal', multimodal_api: 'ollama' },
            false,
            { multimodal_api: 'ollama' },
            true,
            false,
        ],
        [
            'the multimodal source with no API',
            { source: 'multimodal' },
            false,
            { multimodal_api: 'openai' },
            true,
            false,
        ],
        ['the local model', local, false, { multimodal_api: '', auto_mode: false }, true, true],
        [
            'the local model, with portraits captioned',
            local,
            true,
            { multimodal_api: 'openai', auto_mode: false },
            true,
            true,
        ],
        [
            'the local model, with portraits captioned and no API saved',
            { source: 'local' },
            true,
            { multimodal_api: 'openai', auto_mode: false },
            true,
            true,
        ],
        ['AI Horde', { source: 'horde' }, false, { multimodal_api: '', auto_mode: false }, true, true],
        ['the Extras API', { source: 'extras' }, false, { multimodal_api: '', auto_mode: false }, true, true],
        ['the old local flag, on', { local: true }, false, { multimodal_api: '', auto_mode: false }, true, true],
        [
            'the old local flag, off',
            { local: false, source: 'extras' },
            false,
            { multimodal_api: '', auto_mode: false },
            true,
            true,
        ],
        [
            'the old OpenAI source',
            { source: 'openai' },
            false,
            { multimodal_api: 'openai', multimodal_model: 'gpt-5.6-luna' },
            true,
            false,
        ],
    ])('%s', (_, saved, keepApi, expected, changed, notice) => {
        const caption = structuredClone(saved);
        expect(migrateCaptionSource(caption, { keepApi })).toEqual({ changed, notice });
        expect(caption).toEqual(expected);
        expect(migrateCaptionSource(caption, { keepApi })).toEqual({ changed: false, notice: false });
    });
});

describe('migrateVectorsSource', () => {
    const allOn = { enabled_chats: true, enabled_files: true, enabled_world_info: true };
    const allOff = { enabled_chats: false, enabled_files: false, enabled_world_info: false };
    test.each([
        ['a source that stays', { source: 'ollama', ...allOn }, { source: 'ollama', ...allOn }, false, false],
        ['no source yet', { source: '' }, { source: '' }, false, false],
        [
            'the local model, with every feature on',
            { source: 'transformers', ...allOn },
            { source: '', ...allOff },
            true,
            true,
        ],
        [
            'the local model, with chats on',
            { source: 'transformers', enabled_chats: true },
            { source: '', enabled_chats: false },
            true,
            true,
        ],
        [
            'the local model, with every feature off',
            { source: 'transformers', ...allOff },
            { source: '', ...allOff },
            true,
            false,
        ],
        ['no saved source, the old default', { enabled_chats: true }, { source: '', enabled_chats: false }, true, true],
        ['TensorFlow', { source: 'local', enabled_chats: true }, { source: '', enabled_chats: false }, true, true],
        ['the Extras API', { source: 'extras', enabled_files: true }, { source: '', enabled_files: false }, true, true],
        ['the WebLLM extension', { source: 'webllm', ...allOff }, { source: '', ...allOff }, true, false],
        [
            'the summary source and WebLLM model',
            { source: 'openai', summary_source: 'webllm', webllm_model: 'x' },
            { source: 'openai' },
            true,
            false,
        ],
    ])('%s', (_, saved, expected, changed, notice) => {
        const vectors = structuredClone(saved);
        expect(migrateVectorsSource(vectors)).toEqual({ changed, notice });
        expect(vectors).toEqual(expected);
        expect(migrateVectorsSource(vectors)).toEqual({ changed: false, notice: false });
    });
});

describe('migrateTtsProvider', () => {
    test.each([
        [
            'a provider that stays',
            { currentProvider: 'OpenAI', enabled: true },
            { currentProvider: 'OpenAI', enabled: true },
            null,
            false,
        ],
        ['no provider', { currentProvider: '', enabled: true }, { currentProvider: '', enabled: true }, null, false],
        [
            'Azure, turned off without saved voices',
            { currentProvider: 'Azure', enabled: false, Azure: {}, VITS: {} },
            { currentProvider: '', enabled: false },
            'Azure',
            true,
        ],
        [
            'System, turned on',
            { currentProvider: 'System', enabled: true, System: {} },
            { currentProvider: '', enabled: true },
            'System',
            true,
        ],
        [
            'System, turned off',
            { currentProvider: 'System', enabled: false, System: { voiceMap: {} } },
            { currentProvider: '', enabled: false },
            'System',
            false,
        ],
        [
            'Kokoro, off, with voices',
            { currentProvider: 'Kokoro', Kokoro: { voiceMap: { Alice: 'af_bella' } } },
            { currentProvider: '' },
            'Kokoro',
            true,
        ],
        [
            'an old text voice map',
            { currentProvider: 'Edge', Edge: { voiceMap: 'Alice:en-US-Jenny' } },
            { currentProvider: '' },
            'Edge',
            true,
        ],
        [
            'SpeechT5, whose uploaded speakers are kept',
            { currentProvider: 'SpeechT5', SpeechT5: { speakers: [{ voice_id: 'x' }] } },
            { currentProvider: '', SpeechT5: { speakers: [{ voice_id: 'x' }] } },
            'SpeechT5',
            false,
        ],
        [
            'Google Translate, turned on',
            { currentProvider: 'Google Translate', enabled: true, 'Google Translate': { voiceMap: { Alice: 'en' } } },
            { currentProvider: '', enabled: true },
            'Google Translate',
            true,
        ],
        ['NovelAI', { currentProvider: 'Novel', Novel: { voiceMap: {} } }, { currentProvider: '' }, 'Novel', false],
        ['Coqui', { currentProvider: 'Coqui', Coqui: {} }, { currentProvider: '' }, 'Coqui', false],
        [
            'settings left by removed providers that are not selected',
            { currentProvider: 'OpenAI', Edge: {}, System: {}, Kokoro: {}, 'Google Translate': {} },
            { currentProvider: 'OpenAI' },
            null,
            false,
        ],
    ])('%s', (_, saved, expected, removedProvider, notice) => {
        const tts = structuredClone(saved);
        const changed = JSON.stringify(saved) !== JSON.stringify(expected);
        expect(migrateTtsProvider(tts)).toEqual({ changed, removedProvider, notice });
        expect(tts).toEqual(expected);
        expect(migrateTtsProvider(tts)).toEqual({ changed: false, removedProvider: null, notice: false });
    });
});
