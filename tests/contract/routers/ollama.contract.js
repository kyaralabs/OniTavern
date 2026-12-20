import { describe, expect, test } from 'vitest';

import { provider } from '../util/outbound.js';
import { usePair } from '../util/pair.js';

describe('ollama: pulling a model and captioning a picture', () => {
    const servers = usePair();
    /** What both servers asked the provider, as lines. */
    const asked = async () =>
        (await servers.pair.sameOutbound()).map((request) => `${request.method} ${request.url} ${request.state}`);
    /** @type {(fields: Record<string, string>) => { body: string, headers: Record<string, string> }} */
    const urlencoded = (fields) => ({
        body: new URLSearchParams(fields).toString(),
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
    });

    test('a model is pulled', async () => {
        const visitor = await servers.open();
        const download = '/api/ollama/download';
        const asks = 'POST /api/pull';

        for (const { json, schemaIssue } of [
            { json: {}, schemaIssue: 'body.name (invalid type), body.api_server (expected string)' },
            { json: { name: 'llama3' }, schemaIssue: 'body.api_server (expected string)' },
            { json: { api_server: 'http://ollama.test:11434' }, schemaIssue: 'body.name (invalid type)' },
            { json: { name: '', api_server: 'x' } },
        ]) {
            await visitor.same({ path: download, json, schemaIssue }, 400);
        }
        expect(await asked()).toEqual([]);

        servers.pair.answerOutbound(provider({ [asks]: [200, { status: 'success' }] }));
        const pulled = await visitor.same(
            { path: download, json: { name: 'llama3:8b', api_server: 'http://ollama.test:11434/' } },
            200,
        );
        expect(pulled.json).toEqual({ ok: true });
        expect(pulled.headers['content-type']).toEqual(['application/json; charset=utf-8']);
        expect(await servers.pair.sameOutbound()).toMatchObject([
            {
                method: 'POST',
                url: 'http://ollama.test:11434/api/pull',
                headers: { 'content-type': 'application/json' },
                body: { name: 'llama3:8b', stream: false },
                state: 'answered',
            },
        ]);

        // A form, and a name that is no text.
        await visitor.same({ path: download, ...urlencoded({ name: 'phi', api_server: 'http://other.test' }) }, 200);
        await visitor.same({ path: download, json: { name: 7, api_server: 'http://ollama.test:11434' } }, 200);
        expect((await servers.pair.sameOutbound()).map((request) => [request.url, request.body])).toEqual([
            ['http://other.test/api/pull', { name: 'phi', stream: false }],
            ['http://ollama.test:11434/api/pull', { name: 7, stream: false }],
        ]);

        // An address that is none: nothing is asked.
        await visitor.same(
            {
                path: download,
                json: { name: 'llama3', api_server: 42 },
                schemaIssue: 'body.api_server (expected string)',
            },
            500,
        );
        expect(await asked()).toEqual([]);

        const json = { name: 'llama3', api_server: 'http://ollama.test:11434' };
        servers.pair.answerOutbound(provider({ [asks]: [404, { error: 'pull model manifest: file does not exist' }] }));
        const refused = await visitor.same({ path: download, json }, 500);
        expect(refused.json).toEqual({ error: true });
        servers.pair.answerOutbound((request, response) => void response.end('<html>'));
        const malformed = await visitor.same({ path: download, json }, 500);
        expect(malformed.raw.body?.toString()).toBe('Internal Server Error');
        servers.pair.answerOutbound((request, response) => void response.destroy());
        await visitor.same({ path: download, json }, 500);
        expect(await asked()).toHaveLength(3);
    });

    test('a picture is captioned', async () => {
        const visitor = await servers.open();
        const caption = '/api/ollama/caption-image';
        const asks = 'POST /api/generate';
        const json = {
            server_url: 'http://ollama.test:11434/v1/',
            model: 'llava',
            prompt: 'Describe it.',
            image: 'aGk=',
        };

        for (const missing of ['server_url', 'model']) {
            await visitor.same({ path: caption, json: { ...json, [missing]: '' } }, 400);
        }
        expect(await asked()).toEqual([]);

        servers.pair.answerOutbound(provider({ [asks]: [200, { model: 'llava', response: 'A cat ☂ on Zoë’s mat.' }] }));
        const captioned = await visitor.same({ path: caption, json }, 200);
        expect(captioned.json).toEqual({ caption: 'A cat ☂ on Zoë’s mat.' });
        expect(captioned.headers['content-type']).toEqual(['application/json; charset=utf-8']);
        expect(await servers.pair.sameOutbound()).toMatchObject([
            {
                method: 'POST',
                url: 'http://ollama.test:11434/api/generate',
                headers: { 'content-type': 'application/json' },
                body: { model: 'llava', prompt: 'Describe it.', images: ['aGk='], stream: false },
                state: 'answered',
            },
        ]);

        // Without a prompt or a picture, and from a form.
        await visitor.same({ path: caption, json: { server_url: 'http://ollama.test', model: 'llava' } }, 200);
        await visitor.same({ path: caption, ...urlencoded({ server_url: 'http://other.test/v1', model: 'm' }) }, 200);
        expect((await servers.pair.sameOutbound()).map((request) => [request.url, request.body])).toEqual([
            ['http://ollama.test/api/generate', { model: 'llava', images: [null], stream: false }],
            ['http://other.test/api/generate', { model: 'm', images: [null], stream: false }],
        ]);

        // No caption.
        for (const value of [{ response: '' }, { done: true }, null, 'a text', []]) {
            servers.pair.answerOutbound(provider({ [asks]: [200, value] }));
            const empty = await visitor.same({ path: caption, json }, 500);
            expect(empty.json).toEqual({ error: true });
        }
        expect(await asked()).toHaveLength(5);

        servers.pair.answerOutbound(provider({ [asks]: [404, { error: 'model "llava" not found' }] }));
        const refused = await visitor.same({ path: caption, json }, 500);
        expect(refused.json).toEqual({ error: true });
        servers.pair.answerOutbound((request, response) => void response.end('<html>'));
        const malformed = await visitor.same({ path: caption, json }, 500);
        expect(malformed.raw.body?.toString()).toBe('Internal Server Error');
        servers.pair.answerOutbound((request, response) => void response.destroy());
        await visitor.same({ path: caption, json }, 500);
        expect(await asked()).toHaveLength(3);
    });
});
