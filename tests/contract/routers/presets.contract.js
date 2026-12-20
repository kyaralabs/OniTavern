import { describe, expect, test } from 'vitest';

import { GOLDEN } from '../util/fixtures.js';
import { usePair } from '../util/pair.js';

describe('the presets', () => {
    const servers = usePair({ userTemplate: GOLDEN });
    /** @type {(visitor: Awaited<ReturnType<typeof servers.open>>, route: string) => (json: any, status: number, issue?: string) => Promise<any>} */
    const to = (visitor, route) => (json, status, issue) =>
        visitor.same({ path: `/api/presets/${route}`, json, schemaIssue: issue }, status);

    test('a preset is saved, by the kind it is of', async () => {
        const visitor = await servers.open();
        const save = to(visitor, 'save');
        const preset = { temperature: 0.7, prompts: [{ identifier: 'main', content: 'Zoë ☂' }], empty: null };
        expect((await save({ apiId: 'openai', name: 'Zoë ☂', preset }, 200)).json).toEqual({ name: 'Zoë ☂' });
        await save({ apiId: 'reasoning', name: 'Thinks', preset: { prefix: '<think>', suffix: '</think>' } }, 200);
        // Over one that is there, and under a name that is no name of a file.
        await save({ apiId: 'openai', name: 'Golden Preset', preset: { a: 1 } }, 200);
        expect((await save({ apiId: 'openai', name: '../up/a:b', preset: 'a text' }, 200)).json).toEqual({
            name: '..upab',
        });
        await save({ apiId: 'openai', name: 7, preset }, 500, 'body.name (expected string)');
        await save({ apiId: 'openai', name: '', preset }, 400);
        await save({ apiId: 'openai', name: 'x', preset: 0 }, 400);
        await save({ apiId: 'openai', name: 'x' }, 400, 'body.preset (required)');
        await save({ apiId: 'kobold', name: 'x', preset }, 400);
        await save({ name: 'x', preset }, 400, 'body.apiId (expected string)');
        await save({}, 500, 'body.apiId (expected string), body.name (expected string), body.preset (required)');
    });

    test('a preset is deleted', async () => {
        const visitor = await servers.open();
        const remove = to(visitor, 'delete');
        await remove({ apiId: 'openai', name: 'Legacy 1.9' }, 200);
        await remove({ apiId: 'openai', name: 'Legacy 1.9' }, 404);
        await remove({ apiId: 'reasoning', name: 'Legacy 1.9' }, 404);
        await remove({ apiId: 'openai', name: '../settings' }, 404);
        await remove({ apiId: 'kobold', name: 'Legacy 1.9' }, 400);
        await remove({ apiId: 'openai', name: '' }, 400);
        await remove({ apiId: 'openai', name: 7 }, 500, 'body.name (expected string)');
        await remove({}, 500, 'body.apiId (expected string), body.name (expected string)');
    });

    test('a preset that came with the app is given again', async () => {
        const visitor = await servers.open();
        const restore = to(visitor, 'restore');
        const given = await restore({ apiId: 'openai', name: 'Default' }, 200);
        expect(given.json.isDefault).toBe(true);
        expect(given.json.preset).toHaveProperty('prompts');
        expect((await restore({ apiId: 'reasoning', name: 'DeepSeek' }, 200)).json.isDefault).toBe(true);
        // One of another kind, and one that did not come with the app.
        expect((await restore({ apiId: 'reasoning', name: 'Default' }, 200)).json).toEqual({
            isDefault: false,
            preset: {},
        });
        await restore({ apiId: 'openai', name: 'Golden Preset' }, 200);
        await restore({ apiId: 'kobold', name: 'Default' }, 200);
        await restore({ apiId: 'openai', name: 7 }, 500, 'body.name (expected string)');
        await restore({}, 500, 'body.apiId (expected string), body.name (expected string)');
    });
});
