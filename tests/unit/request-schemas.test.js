import { afterEach, expect, test, vi } from 'vitest';
import { z } from 'zod';
import { createRouter } from '../../src/routing.js';
import { characters } from '../../src/schemas/characters.ts';
import { chatCompletions } from '../../src/schemas/chat-completions.ts';
import { vectors } from '../../src/schemas/vectors.ts';
import { images } from '../../src/schemas/images.ts';
import { checkRequests } from '../../src/schemas/check.ts';

afterEach(() => {
    vi.restoreAllMocks();
});

function fixture() {
    const app = createRouter();
    const schema = z.looseObject({ password: z.string(), payload: z.unknown() });
    app.use(checkRequests({ 'POST /save/:id': { body: schema } }));
    const received = vi.fn();
    app.post('/save/:id', (c) => {
        received(c.env.incoming.body);
        return c.text('saved');
    });
    /** @param {unknown} body */
    const save = (body) => {
        const incoming = { body, url: '/save/private-name', method: 'POST' };
        return app.request('http://localhost/save/private-name', { method: 'POST' }, { incoming });
    };
    return { received, save };
}

test('the handler gets the original parsed body and opaque data is never traversed', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { received, save } = fixture();
    const payload = {
        data: 'x'.repeat(32 * 1024 * 1024),
        get nested() {
            throw new Error('read payload');
        },
    };
    const body = Object.freeze({ password: 'valid', payload });
    expect(await (await save(body)).text()).toBe('saved');
    expect(received.mock.calls[0][0]).toBe(body);
    expect(warn).not.toHaveBeenCalled();
});

test('one warning per mismatch uses only the template, field paths and codes', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { received, save } = fixture();
    for (const password of [['sensitive'], ['different']]) {
        const body = { password, payload: 'private' };
        const response = await save(body);
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: 'Invalid request: body.password (expected string)' });
    }
    expect(received).not.toHaveBeenCalled();
    const extra = { password: 'valid', payload: null, 'user data': 'private' };
    await save(extra);
    expect(received.mock.lastCall[0]).toBe(extra);
    expect(warn.mock.calls).toEqual([['Request schema mismatch: POST /save/:id body.password invalid_type']]);
});

test('HEAD checks the GET template with the original case, decoded parameter and parsed query', async () => {
    const app = createRouter();
    const report = vi.fn();
    const route = 'GET /list/:folder?';
    const params = z.looseObject({ folder: z.literal('My Folder').optional() });
    const query = z.looseObject({ tag: z.array(z.string()) });
    app.use(checkRequests({ [route]: { params, query } }, { report }));
    app.get('/list/:folder?', (c) => c.text('ok'));
    // A later catch-all also matches the request but never handles it.
    app.use(async (_c, next) => next());
    for (const url of ['/list/My%20Folder?tag=one&tag=two', '/list?tag=one&tag=two', '/list/wrong?tag=one']) {
        const response = await app.request(url, { method: 'HEAD' }, { incoming: { url } });
        expect(response.status).toBe(url.includes('wrong') ? 400 : 200);
    }
    expect(report.mock.calls).toEqual([[route + ' query.tag invalid_type, params.folder invalid_value']]);
});

test('an avatars array selects bulk merge even when a single avatar is also present', () => {
    const { body } = characters['POST /api/characters/merge-attributes'];
    const avatar = 'Mira.png';
    expect(body.safeParse({ avatar, description: 'Sailor' }).success).toBe(true);
    expect(body.safeParse({ avatars: [avatar], data: { description: 'Sailor' } }).success).toBe(true);
    expect(body.safeParse({ avatar, avatars: [avatar] }).success).toBe(false);
});

test('media selectors accept numeric strings without converting them', () => {
    const { body } = images['POST /api/images/list/:folder?'];
    for (const type of [4, '4.0', ' 4 ']) {
        expect(body.parse({ folder: 'Mixed', type }).type).toBe(type);
    }
    expect(body.safeParse({ folder: 'Mixed', type: 'audio' }).success).toBe(false);
});

test('OpenRouter can select the website model and take provider-specific messages', () => {
    const { body } = chatCompletions['POST /api/backends/chat-completions/generate'];
    const request = {
        chat_completion_source: 'openrouter',
        model: null,
        messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:' } }] }],
        temperature: '0.5',
        stream: false,
        extra_body: { future_option: true },
    };
    expect(body.parse(request)).toEqual(request);
});

test('embedding errors never use the prompt as a field name', () => {
    const { body } = vectors['POST /api/vector/query'];
    const result = body.safeParse({
        source: 'koboldcpp',
        collectionId: 'Chat',
        searchText: 'ask',
        embeddings: { 'private prompt': [1, 'bad'] },
    });
    expect(result.error?.issues.map((issue) => issue.path)).toEqual([['embeddings']]);
});
