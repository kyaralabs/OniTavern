import { describe, expect, test } from 'vitest';
import { usePair } from '../util/pair.ts';

describe('routes retired since the reference commit', () => {
    const servers = usePair({ config: { enableDownloadableTokenizers: false } });

    test.for([
        ['/api/azure/list', 403],
        ['/api/azure/generate', 403],
        ['/api/minimax/generate-voice', 400],
        ['/api/volcengine/generate-voice', 403],
        ['/api/openai/chutes/generate-voice', 400],
        ['/api/openai/electronhub/generate-voice', 400],
        ['/api/speech/pollinations/generate', 400],
        ['/api/speech/pollinations/voices', 500, 'https://gen.pollinations.ai/text/models'],
        [
            '/api/google/generate-video',
            500,
            'https://generativelanguage.googleapis.com/v1beta/models/veo-3.1-generate-preview:predictLongRunning',
        ],
        ['/api/openai/generate-video', 400],
        ['/api/sd/aimlapi/generate-image', 400],
        ['/api/sd/aimlapi/models', 400],
        ['/api/sd/bfl/generate', 400],
        ['/api/sd/chutes/generate', 400],
        ['/api/sd/chutes/models', 400],
        ['/api/sd/comfyrunpod/generate', 400],
        ['/api/sd/comfyrunpod/ping', 400],
        ['/api/sd/drawthings/generate', 500],
        ['/api/sd/drawthings/get-model', 500],
        ['/api/sd/drawthings/get-upscaler', 500],
        ['/api/sd/drawthings/ping', 500],
        ['/api/sd/electronhub/generate', 400],
        ['/api/sd/electronhub/models', 400],
        ['/api/sd/electronhub/sizes', 500, 'https://api.electronhub.ai/v1/models/undefined'],
        ['/api/sd/falai/generate', 400],
        ['/api/sd/falai/models', 500, 'https://fal.ai/api/models?categories=text-to-image&page=1'],
        ['/api/sd/huggingface/generate', 400],
        ['/api/sd/pollinations/generate', 400],
        ['/api/sd/pollinations/models', 500, 'https://gen.pollinations.ai/image/models'],
        ['/api/sd/sdcpp/generate', 500],
        ['/api/sd/sdcpp/models', 500],
        ['/api/sd/sdcpp/ping', 500],
        ['/api/sd/stability/generate', 400],
        ['/api/sd/together/generate', 400],
        ['/api/sd/together/models', 400],
        ['/api/sd/workersai/generate', 400],
        ['/api/sd/workersai/models', 400],
        ['/api/sd/xai/generate', 400],
        ['/api/sd/zai/generate', 400],
        ['/api/sd/zai/generate-video', 400],
        ['/api/backends/chat-completions/bias', 400],
        ['/api/tokenizers/openai/count', 200],
        ...[
            'openai',
            'gpt2',
            'llama',
            'llama3',
            'gemma',
            'mistral',
            'jamba',
            'claude',
            'yi',
            'qwen2',
            'command-a',
            'command-r',
            'nemo',
            'deepseek',
        ].flatMap((model) => ['encode', 'decode'].map((action) => ['/api/tokenizers/' + model + '/' + action, 200])),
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
    ])('POST %s answers like a missing route', async ([path, status, upstream]) => {
        const visitor = await servers.open();
        const { reference, candidate } = await visitor.send({ path: String(path), json: {} });
        expect(reference.description.status).toBe(status);
        expect(candidate.description.status).toBe(404);
        if (upstream) {
            // These retired routes contacted a provider even with no key or request fields.
            expect(await servers.pair.reference.outbound.takeRequests()).toMatchObject([
                { url: upstream, state: 'answered' },
            ]);
            expect(await servers.pair.candidate.outbound.takeRequests()).toEqual([]);
        }
        const missing = await visitor.send({ path: String(path) + '-missing', json: {} });
        expect(candidate.description).toEqual(missing.candidate.description);
    });
});
