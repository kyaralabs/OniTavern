import { expect, test } from 'vitest';
import { resolveGoogleTtsModel } from '../../public/scripts/extensions/tts/google-native-models.js';

test('Google speech chooses current models for direct requests and preserves other endpoint IDs', () => {
    const lite = 'gemini-3.8-flash-lite-tts';
    const preview = 'gemini-3.1-flash-tts-preview';
    for (const [saved, direct] of [
        ['', lite],
        ['gemini-2.5-flash-preview-tts', lite],
        [preview, lite],
        ['gemini-2.5-pro-preview-tts', 'gemini-3.8-flash-tts'],
        ['my-model', 'my-model'],
    ]) {
        expect(resolveGoogleTtsModel(saved, 'makersuite', '')).toBe(direct);
        expect(resolveGoogleTtsModel(saved, 'makersuite', 'https://proxy.test')).toBe(saved || preview);
        expect(resolveGoogleTtsModel(saved, 'vertexai', '')).toBe(saved || preview);
    }
});
