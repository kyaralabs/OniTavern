import { describe, expect, test } from 'vitest';

import type { SecretStateMap } from '../../../src/endpoints/secrets.ts';
import { provider } from '../util/outbound.ts';
import { usePair } from '../util/pair.ts';

describe('anthropic: a picture is captioned by Claude', () => {
    const servers = usePair();
    const path = '/api/anthropic/caption-image';
    const image = 'data:image/png;base64,iVBORw0KGgo=';
    const json = { image, model: 'claude-test', prompt: 'What is in this picture?' };
    const answerWith = (message: unknown, status = 200) =>
        servers.pair.answerOutbound(provider({ 'POST /v1/messages': [status, message] }));

    test('the caption of the provider is passed on', async () => {
        const visitor = await servers.open();
        await visitor.same(
            { path: '/api/secrets/write', json: { key: 'api_key_claude', value: 'secret of Claude' } },
            200,
        );

        answerWith({ content: [{ type: 'text', text: 'A cat ☂' }] });
        const captioned = await visitor.same({ path, json }, 200);
        expect(captioned.json).toEqual({ caption: 'A cat ☂' });
        expect(captioned.headers['content-type']).toEqual(['application/json; charset=utf-8']);
        expect(await servers.pair.sameOutbound()).toMatchObject([
            {
                method: 'POST',
                url: 'https://api.anthropic.com/v1/messages',
                headers: {
                    'content-type': 'application/json',
                    'anthropic-version': '2023-06-01',
                    'x-api-key': 'secret of Claude',
                },
                body: {
                    model: 'claude-test',
                    max_tokens: 4096,
                    messages: [
                        {
                            role: 'user',
                            content: [
                                {
                                    type: 'image',
                                    source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' },
                                },
                                { type: 'text', text: 'What is in this picture?' },
                            ],
                        },
                    ],
                },
                state: 'answered',
            },
        ]);

        // A caption that is not a text is passed on as it is.
        answerWith({ content: [{ text: { parts: ['a', 1] } }] });
        expect((await visitor.same({ path, json }, 200)).json).toEqual({ caption: { parts: ['a', 1] } });
        await servers.pair.sameOutbound();
    });

    test('without a saved key or a password, the provider is asked anyway', async () => {
        const visitor = await servers.open();
        // Every test of the file is the same user: remove the key that another test saved.
        const savedKeys = async () =>
            (await visitor.same<SecretStateMap>({ path: '/api/secrets/read', json: {} }, 200)).json.api_key_claude;
        for (let tries = 0; (await savedKeys()) && tries < 5; tries++) {
            await visitor.same({ path: '/api/secrets/delete', json: { key: 'api_key_claude' } }, 204);
        }
        expect(await savedKeys()).toBeNull();

        answerWith({ content: [{ text: 'Without a key' }] });
        expect((await visitor.same({ path, json }, 200)).json).toEqual({ caption: 'Without a key' });
        await visitor.same({ path, json: { ...json, reverse_proxy: 'https://proxy.example/v1' } }, 200);
        const asked = await servers.pair.sameOutbound();
        expect(asked.map((request) => request.url)).toEqual([
            'https://api.anthropic.com/v1/messages',
            'https://proxy.example/v1/messages',
        ]);
        // An empty key, and a proxy without a password gets the word `undefined`.
        expect(asked.map((request) => request.headers['x-api-key'])).toEqual(['', 'undefined']);
    });

    test('a reverse proxy is asked with its password', async () => {
        const visitor = await servers.open();
        await visitor.same(
            { path: '/api/secrets/write', json: { key: 'api_key_claude', value: 'secret of Claude' } },
            200,
        );
        answerWith({ content: [{ text: 'Through the proxy' }] });
        const proxied = { ...json, reverse_proxy: 'https://proxy.example/v1', proxy_password: 'proxy secret' };
        expect((await visitor.same({ path, json: proxied }, 200)).json).toEqual({ caption: 'Through the proxy' });
        expect(await servers.pair.sameOutbound()).toMatchObject([
            { url: 'https://proxy.example/v1/messages', headers: { 'x-api-key': 'proxy secret' } },
        ]);
    });

    test('an error of the provider keeps its status', async () => {
        const visitor = await servers.open();
        for (const status of [400, 401, 403, 404, 429, 500, 529]) {
            answerWith({ type: 'error', error: { type: 'some_error', message: 'No.' } }, status);
            const refused = await visitor.same({ path, json }, status);
            expect(refused.json).toEqual({ error: true });
            expect(refused.headers['content-type']).toEqual(['application/json; charset=utf-8']);
        }
        expect((await servers.pair.sameOutbound()).map((asked) => asked.state)).toEqual(Array(7).fill('answered'));

        // Statuses that a web answer cannot carry with a body, or at all, are passed on as Express did.
        for (const status of [599, 600, 999]) {
            answerWith({ error: 'Odd.' }, status);
            const refused = await visitor.same({ path, json }, status);
            expect(refused.json).toEqual({ error: true });
            expect(refused.headers['content-type']).toEqual(['application/json; charset=utf-8']);
        }
        servers.pair.answerOutbound((request, response) => void response.writeHead(304).end());
        const unchanged = await visitor.same({ path, json }, 304);
        expect(unchanged.raw.body).toEqual(Buffer.alloc(0));
        expect(unchanged.headers['content-type']).toBeUndefined();
        expect(await servers.pair.sameOutbound()).toHaveLength(4);
    });

    test('an empty caption, malformed data or a broken connection is a failure', async () => {
        const visitor = await servers.open();
        answerWith({ content: [{ text: '' }] });
        const empty = await visitor.same({ path, json }, 500);
        expect(empty.text).toBe('No caption found');
        expect(empty.headers['content-type']).toEqual(['text/html; charset=utf-8']);

        for (const message of [{ content: [] }, {}, [], null, 'a text']) {
            answerWith(message);
            const failed = await visitor.same({ path, json }, 500);
            expect(failed.text).toBe('Internal server error');
            expect(failed.headers['content-type']).toEqual(['text/html; charset=utf-8']);
        }
        servers.pair.answerOutbound((request, response) => void response.end('<html>'));
        await visitor.same({ path, json }, 500);
        // A 205 is a success without a body: there is no caption to read.
        servers.pair.answerOutbound((request, response) => void response.writeHead(205).end());
        expect((await visitor.same({ path, json }, 500)).text).toBe('Internal server error');
        servers.pair.answerOutbound((request, response) => void response.destroy());
        await visitor.same({ path, json }, 500);
        expect(await servers.pair.sameOutbound()).toHaveLength(9);
    });

    test('a request without a picture is refused before the provider is asked', async () => {
        const visitor = await servers.open();
        answerWith({ content: [{ text: 'Never asked' }] });
        const missing = 'body.image (expected string), body.model (expected string)';
        for (const body of [{}, { ...json, image: undefined }, { ...json, image: 7 }]) {
            const schemaIssue = 'model' in body ? 'body.image (expected string)' : missing;
            expect((await visitor.same({ path, json: body, schemaIssue }, 500)).text).toBe('Internal server error');
        }
        await visitor.same({ method: 'POST', path, schemaIssue: missing }, 500);
        expect(await servers.pair.sameOutbound()).toEqual([]);
    });
});
