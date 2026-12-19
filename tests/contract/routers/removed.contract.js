import { describe, expect, test } from 'vitest';
import { usePair } from '../util/pair.js';

describe('routes retired since the reference commit', () => {
    const servers = usePair();

    test.for([
        ['/api/openai/transcribe-audio', 400],
        ['/api/openai/chutes/transcribe-audio', 400],
        ['/api/openai/groq/transcribe-audio', 400],
        ['/api/openai/mistral/transcribe-audio', 400],
        ['/api/openai/zai/transcribe-audio', 400],
        ['/api/backends/kobold/transcribe-audio', 400],
        ['/api/speech/elevenlabs/recognize', 400],
        ['/api/backends/chat-completions/process', 400],
        ['/api/characters/edit-attribute', 400],
        ['/api/worldinfo/list', 200],
        ['/api/image-metadata/folders/get', 200],
        ['/api/image-metadata/cleanup', 200],
        ['/api/search/transcript', 400],
        ['/api/search/serpapi', 400],
        ['/api/search/serper', 400],
        ['/api/search/tavily', 400],
        ['/api/search/searxng', 400],
        ['/api/search/koboldcpp', 400],
        ['/api/search/zai', 400],
    ])('POST %s answers like a missing route', async ([path, status]) => {
        const visitor = await servers.open();
        const { reference, candidate } = await visitor.send({ path: String(path), json: {} });
        expect(reference.description.status).toBe(status);
        expect(candidate.description.status).toBe(404);
        const missing = await visitor.send({ path: String(path) + '-missing', json: {} });
        expect(candidate.description).toEqual(missing.candidate.description);
    });
});
