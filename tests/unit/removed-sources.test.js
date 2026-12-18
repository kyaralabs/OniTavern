import { describe, expect, test } from 'vitest';
import {
    migrateCaptionSource,
    migrateExpressionsApi,
    migrateTtsProvider,
    migrateVectorsSource,
} from '../../public/scripts/removed-sources.js';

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
    test.each([
        ['no saved source', {}, { source: 'local' }],
        ['the multimodal source', { source: 'multimodal' }, { source: 'multimodal' }],
        ['AI Horde', { source: 'horde' }, { source: 'local' }],
        ['the Extras API', { source: 'extras' }, { source: 'local' }],
        ['the old local flag, on', { local: true }, { source: 'local' }],
        ['the old local flag, off', { local: false, source: 'extras' }, { source: 'local' }],
        [
            'the old OpenAI source',
            { source: 'openai' },
            { source: 'multimodal', multimodal_api: 'openai', multimodal_model: 'gpt-5.6-luna' },
        ],
    ])('%s', (_, saved, expected) => {
        const caption = structuredClone(saved);
        migrateCaptionSource(caption);
        expect(caption).toEqual(expected);
    });
});

describe('migrateVectorsSource', () => {
    test.each([
        ['a source that stays', { source: 'ollama' }, { source: 'ollama' }, false, null],
        ['the Extras API', { source: 'extras' }, { source: 'transformers' }, true, 'extras'],
        ['the WebLLM extension', { source: 'webllm' }, { source: 'transformers' }, true, 'webllm'],
        [
            'the summary source and WebLLM model',
            { source: 'openai', summary_source: 'webllm', webllm_model: 'x' },
            { source: 'openai' },
            true,
            null,
        ],
    ])('%s', (_, saved, expected, changed, notice) => {
        const vectors = structuredClone(saved);
        expect(migrateVectorsSource(vectors)).toEqual({ changed, notice });
        expect(vectors).toEqual(expected);
        expect(migrateVectorsSource(vectors)).toEqual({ changed: false, notice: null });
    });
});

describe('migrateTtsProvider', () => {
    test.each([
        ['a provider that stays', { currentProvider: 'OpenAI' }, { currentProvider: 'OpenAI' }, null],
        ['NovelAI', { currentProvider: 'Novel', Novel: { voiceMap: {} } }, { currentProvider: 'System' }, 'Novel'],
        ['Coqui', { currentProvider: 'Coqui', Coqui: {} }, { currentProvider: 'System' }, 'Coqui'],
        ['Edge', { currentProvider: 'Edge', Edge: {} }, { currentProvider: 'System' }, 'Edge'],
        [
            'settings left by a removed provider that is not selected',
            { currentProvider: 'OpenAI', Edge: {} },
            { currentProvider: 'OpenAI' },
            null,
        ],
    ])('%s', (_, saved, expected, removedProvider) => {
        const tts = structuredClone(saved);
        const result = migrateTtsProvider(tts);
        expect(result.removedProvider).toBe(removedProvider);
        expect(result.changed).toBe(JSON.stringify(saved) !== JSON.stringify(expected));
        expect(tts).toEqual(expected);
        expect(migrateTtsProvider(tts)).toEqual({ changed: false, removedProvider: null });
    });
});
