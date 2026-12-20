import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';

import { provider } from '../util/outbound.js';
import { usePair } from '../util/pair.js';

const web = { url: 'http://web.example/base?user=ann', auth: 'ann:secret' };
const comfy = { url: 'http://comfy.example/base/' };

/**
 * @param {string} route
 * @param {object} json
 */
function sd(route, json) {
    return { path: '/api/sd/' + route, json };
}

describe('image generation', () => {
    const servers = usePair();

    test('WebUI replaces the base path, keeps the query and sends Basic authentication', async () => {
        const visitor = await servers.open();
        servers.pair.answerOutbound(
            provider({
                'GET /sdapi/v1/options': [200, {}],
                'GET /sdapi/v1/samplers': [200, [{ name: 'Euler' }]],
                'GET /sdapi/v1/schedulers': [200, [{ name: 'Karras' }]],
                'GET /sdapi/v1/sd-models': [200, [{ title: 'Ink' }]],
            }),
        );
        await visitor.same(sd('ping', web), 200);
        expect((await visitor.same(sd('samplers', web), 200)).json).toEqual(['Euler']);
        expect((await visitor.same(sd('schedulers', web), 200)).json).toEqual(['Karras']);
        expect((await visitor.same(sd('models', web), 200)).json).toEqual([{ value: 'Ink', text: 'Ink' }]);
        const calls = await servers.pair.sameOutbound();
        expect(calls[0]).toMatchObject({
            url: 'http://web.example/sdapi/v1/options?user=ann',
            headers: { authorization: 'Basic ' + Buffer.from(web.auth).toString('base64') },
        });
        servers.pair.answerOutbound(provider({}));
        for (const route of ['ping', 'samplers', 'schedulers', 'models']) await visitor.same(sd(route, web), 500);
    });

    test('WebUI inserts latent upscalers after None and SD.Next supplies its own', async () => {
        const visitor = await servers.open();
        servers.pair.answerOutbound(
            provider({
                'GET /sdapi/v1/upscalers': [200, [{ name: 'None' }, { name: 'Sharp' }]],
                'GET /sdapi/v1/latent-upscale-modes': [200, [{ name: 'Soft' }]],
            }),
        );
        expect((await visitor.same(sd('upscalers', web), 200)).json).toEqual(['None', 'Soft', 'Sharp']);
        await visitor.same(sd('sd-next/upscalers', web), 200);
        expect(await servers.pair.sameOutbound()).toHaveLength(3);
        servers.pair.answerOutbound(provider({ 'GET /sdapi/v1/upscalers': [200, []] }));
        await visitor.same(sd('upscalers', web), 500);
    });

    test('VAEs use the first successful list, falling back to Forge only on failure', async () => {
        const visitor = await servers.open();
        const request = sd('vaes', web);
        const auto = 'GET /sdapi/v1/sd-vae';
        const forge = 'GET /sdapi/v1/sd-modules';
        const fallback = [{ model_name: 'Forge' }];
        servers.pair.answerOutbound(provider({ [auto]: [200, [{ model_name: 'Auto' }]], [forge]: [200, fallback] }));
        expect((await visitor.same(request, 200)).json).toEqual(['Auto']);
        servers.pair.answerOutbound(provider({ [auto]: [404, {}], [forge]: [200, fallback] }));
        expect((await visitor.same(request, 200)).json).toEqual(['Forge']);
        servers.pair.answerOutbound(provider({ [auto]: [200, {}], [forge]: [200, fallback] }));
        await visitor.same(request, 500);
    });

    test('get-model reads the checkpoint as text even on a refusal', async () => {
        const visitor = await servers.open();
        const request = sd('get-model', { url: web.url });
        const target = 'GET /sdapi/v1/options';
        servers.pair.answerOutbound(provider({ [target]: [403, { sd_model_checkpoint: 'Ink' }] }));
        expect((await visitor.same(request, 200)).text).toBe('Ink');
        servers.pair.answerOutbound(provider({ [target]: [200, {}] }));
        expect((await visitor.same(request, 200)).raw.body).toHaveLength(0);
    });

    test('set-model waits for the remaining job after progress reaches zero', async () => {
        const visitor = await servers.open();
        const request = sd('set-model', { ...web, model: 'Ink' });
        const waiting = new Set();
        servers.pair.answerOutbound(
            provider({
                'POST /sdapi/v1/options': [200, {}],
                'GET /sdapi/v1/progress': (call, response, mock) => {
                    response.end(JSON.stringify({ progress: 0, state: { job_count: waiting.has(mock) ? 0 : 1 } }));
                    waiting.add(mock);
                },
            }),
        );
        await visitor.same(request, 200);
        expect(await servers.pair.sameOutbound()).toMatchObject([
            { method: 'POST', body: { sd_model_checkpoint: 'Ink' } },
            { method: 'GET' },
            { method: 'GET' },
        ]);
        servers.pair.answerOutbound(provider({ 'POST /sdapi/v1/options': [400, {}] }));
        await visitor.same(request, 500);
        expect(await servers.pair.sameOutbound()).toHaveLength(1);
    });

    test('only a successful options check can strip Forge modules from a WebUI request', async () => {
        const visitor = await servers.open();
        const overrides = { forge_additional_modules: ['Ink'], clip_skip: 2 };
        const request = sd('generate', { ...web, prompt: 'A cat', override_settings: overrides });
        for (const { code, options, expected } of [
            { code: 200, options: {}, expected: { clip_skip: 2 } },
            { code: 200, options: { forge_preset: false }, expected: overrides },
            { code: 401, options: {}, expected: overrides },
        ]) {
            servers.pair.answerOutbound(
                provider({
                    'GET /sdapi/v1/options': [code, options],
                    'POST /sdapi/v1/txt2img': [200, { images: ['AA=='] }],
                }),
            );
            await visitor.same(request, 200);
            const [, draw] = await servers.pair.sameOutbound();
            expect(draw.body.override_settings).toEqual(expected);
        }
    });

    test('ComfyUI keeps its base path and model filenames while formatting labels', async () => {
        const visitor = await servers.open();
        const info = {
            KSampler: { input: { required: { sampler_name: [['Euler']], scheduler: [['Karras']] } } },
            VAELoader: { input: { required: { vae_name: [['Blue']] } } },
            CheckpointLoaderSimple: { input: { required: { ckpt_name: [['Blue_Ink.ckpt']] } } },
            UNETLoader: { input: { required: { unet_name: [['Pen.safetensors']] } } },
            UnetLoaderGGUF: { input: { required: { unet_name: [['Fine_Pen.gguf']] } } },
        };
        servers.pair.answerOutbound(
            provider({ 'GET /base/system_stats': [200, {}], 'GET /base/object_info': [200, info] }),
        );
        await visitor.same(sd('comfy//ping', comfy), 200);
        expect((await visitor.same(sd('comfy/samplers', comfy), 200)).json).toEqual(['Euler']);
        expect((await visitor.same(sd('comfy/schedulers', comfy), 200)).json).toEqual(['Karras']);
        expect((await visitor.same(sd('comfy/vaes', comfy), 200)).json).toEqual(['Blue']);
        expect((await visitor.same(sd('comfy/models', comfy), 200)).json).toEqual([
            { value: 'Blue_Ink.ckpt', text: 'Blue Ink' },
            { value: 'Pen.safetensors', text: 'UNet: Pen' },
            { value: 'Fine_Pen.gguf', text: 'GGUF: Fine Pen' },
        ]);
        servers.pair.answerOutbound(provider({}));
        for (const route of ['ping', 'samplers', 'schedulers', 'vaes', 'models'])
            await visitor.same(sd('comfy/' + route, comfy), 500);
    });

    test('a ComfyUI workflow round-trips as a string through save, rename, load and delete', async () => {
        const visitor = await servers.open();
        const name = 'Ink ☂.json';
        const renamed = 'Pen.JSON';
        const workflow = '{\n  "prompt": "%prompt%"\n}\n';
        const saved = await visitor.same(sd('comfy/save-workflow', { file_name: name, workflow }), 200);
        expect(saved.json).toContain(name);
        await servers.pair.sameData();
        await visitor.same(sd('comfy/rename-workflow', { old_name: name, new_name: renamed }), 204);
        await servers.pair.sameData();
        const list = await visitor.same(sd('comfy/workflows', {}), 200);
        expect(list.json).toContain(renamed);
        expect(list.json).not.toContain(name);
        const loaded = await visitor.same(sd('comfy/workflow', { file_name: renamed }), 200);
        expect(loaded.raw.body?.toString()).toBe(JSON.stringify(workflow));
        expect(loaded.headers['content-type']).toEqual(['text/html; charset=utf-8']);
        await visitor.same(sd('comfy/delete-workflow', { file_name: renamed }), 200);
        const fallback = await visitor.same(sd('comfy/workflow', { file_name: renamed }), 200);
        const folder = path.join(servers.pair.candidate.userDirectory, 'user/workflows');
        expect(JSON.parse(fallback.raw.body.toString())).toBe(
            fs.readFileSync(path.join(folder, 'Default_Comfy_Workflow.json'), 'utf8'),
        );
    });

    test('workflow rename checks both names and leaves existing files intact on refusal', async () => {
        const visitor = await servers.open();
        const old = 'Default_Comfy_Workflow.json';
        for (const [old_name, new_name, code] of [
            ['dir/' + old, 'New.json', 400],
            [old, 'dir/New.json', 400],
            [old, 'New.txt', 400],
            // Conversion fails in the validator for an array, and in the handler for the object alone.
            [old, [{ toString: 1 }], 500],
            [old, { toString: 1 }, 500],
            ['Missing.json', 'New.json', 404],
            [old, 'Char_Avatar_Comfy_Workflow.json', 409],
        ]) {
            const schemaIssue = typeof new_name === 'string' ? undefined : 'body.new_name (expected string)';
            await visitor.same({ ...sd('comfy/rename-workflow', { old_name, new_name }), schemaIssue }, Number(code));
        }
    });

    test('ComfyUI sends the failing node details and never requests an image', async () => {
        const visitor = await servers.open();
        const failure = {
            node_type: 'Sampler',
            node_id: '42',
            exception_type: 'ValueError',
            exception_message: 'Missing model',
        };
        const status = {
            status_str: 'error',
            messages: [
                ['execution_start', {}],
                ['execution_error', failure],
            ],
        };
        servers.pair.answerOutbound(
            provider({
                'POST /base/prompt': [200, { prompt_id: 'p' }],
                'GET /base/history/p': [200, { p: { status } }],
            }),
        );
        const result = await visitor.same(sd('comfy/generate', { ...comfy, prompt: '{"prompt":{}}' }), 500);
        expect(result.text).toContain('Sampler [42] ValueError: Missing model');
        expect(await servers.pair.sameOutbound()).toHaveLength(2);
    });

    test('NanoGPT lists only image models and returns the first generated image', async () => {
        const visitor = await servers.open();
        const models = sd('nanogpt//models', {});
        const draw = sd('nanogpt/generate', { prompt: 'A cat', model: 'ink' });
        await visitor.same(models, 400);
        await visitor.same(draw, 400);
        expect(await servers.pair.sameOutbound()).toEqual([]);
        await visitor.same({ path: '/api/secrets/write', json: { key: 'api_key_nanogpt', value: 'test-key' } }, 200);
        const listing = 'GET /api/models';
        const generate = 'POST /api/generate-image';
        servers.pair.answerOutbound(
            provider({
                [listing]: [200, { models: { image: { ink: { model: 'ink', name: 'Ink' } }, chat: {} } }],
                [generate]: [200, { data: [{ b64_json: 'AA==' }, { b64_json: 'BB==' }] }],
            }),
        );
        expect((await visitor.same(models, 200)).json).toEqual([{ value: 'ink', text: 'Ink' }]);
        expect((await visitor.same(draw, 200)).json).toEqual({ image: 'AA==' });
        expect(await servers.pair.sameOutbound()).toMatchObject([
            { headers: { 'x-api-key': 'test-key' } },
            { headers: { 'x-api-key': 'test-key' }, body: draw.json },
        ]);
        for (const code of [200, 429]) {
            servers.pair.answerOutbound(provider({ [listing]: [code, {}], [generate]: [code, {}] }));
            await visitor.same(models, 500);
            await visitor.same(draw, 500);
        }
    });
});
