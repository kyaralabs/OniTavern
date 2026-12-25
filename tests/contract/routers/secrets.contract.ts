import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';

import type { Reply } from '../../../shared/contracts/responses.ts';
import type { SecretStateMap } from '../../../src/endpoints/secrets.ts';
import { usePair, type Visitor } from '../util/pair.ts';

const key = 'api_key_custom';
type SavedKeys = SecretStateMap & { [key]: NonNullable<SecretStateMap[string]> };
const base = '/api/secrets';
const settings = { method: 'POST', path: base + '/settings' };
const read = { method: 'POST', path: base + '/read' };
const view = { method: 'POST', path: base + '/view' };

/** Each server makes its own ID. Use the actual IDs when selecting a value, before the comparison masks them. */
async function write(visitor: Visitor, value: string, label?: string) {
    const saved = await visitor.send({ path: base + '/write', json: { key, value, label } });
    visitor.compare(saved, 200);
    return {
        reference: JSON.parse(String(saved.reference.exchange.body)).id,
        candidate: JSON.parse(String(saved.candidate.exchange.body)).id,
    };
}

describe('secrets with the default settings', () => {
    const servers = usePair();

    test('the browser can manage masked values without seeing the keys', async () => {
        const visitor = await servers.open();
        expect((await visitor.same(settings, 200)).json).toEqual({ allowKeysExposure: false });
        const first = await write(visitor, 'short');
        const second = await write(visitor, 'a long test value 123', 'Work');
        await visitor.same(view, 403);
        await visitor.same(({ name }) => ({ path: base + '/find', json: { key, id: first[name] } }), 403);

        const saved = await visitor.same<SecretStateMap>(read, 200);
        expect(JSON.parse(saved.raw.body.toString())[key]).toEqual([
            { id: first.candidate, label: 'Unlabeled', active: false, value: '**********' },
            { id: second.candidate, label: 'Work', active: true, value: '*******123' },
        ]);

        await visitor.same(
            ({ name }) => ({ path: base + '/rename', json: { key, id: first[name], label: 'Home ☂' } }),
            204,
        );
        await visitor.same(({ name }) => ({ path: base + '/rotate', json: { key, id: first[name] } }), 204);
        const rotated = await visitor.same<SavedKeys>(read, 200);
        expect(rotated.json[key][0]).toMatchObject({ label: 'Home ☂', active: true });
        await servers.pair.sameData();

        // Without an ID the browser deletes the active value. The remaining one becomes active.
        await visitor.same({ path: base + '/delete', json: { key } }, 204);
        const remaining = await visitor.same<SecretStateMap>(read, 200);
        expect(remaining.json[key]).toMatchObject([{ label: 'Work', active: true }]);
        await visitor.same(({ name }) => ({ path: base + '/delete', json: { key, id: second[name] } }), 204);
        expect((await visitor.same<SecretStateMap>(read, 200)).json[key]).toBeNull();
    });

    test('missing fields and an invalid value', async () => {
        const visitor = await servers.open();
        await visitor.same(
            {
                path: base + '/write',
                json: { key, value: 42 },
                schemaIssue: 'body.value (expected string)',
            },
            400,
        );
        await visitor.same({ path: base + '/rotate', json: { key }, schemaIssue: 'body.id (expected string)' }, 400);
        await visitor.same(
            {
                path: base + '/rename',
                json: { key, id: 'missing' },
                schemaIssue: 'body.label (expected string)',
            },
            400,
        );
    });
});

describe('secrets with exposure enabled', () => {
    const servers = usePair({ config: { enableUserAccounts: true, allowKeysExposure: true } });

    async function login(handle = 'default-user') {
        const visitor = await servers.open();
        await visitor.same({ path: '/api/users/login', json: { handle } }, 200);
        return visitor;
    }

    test('each user can see their own active value and look up an older one by ID', async () => {
        const admin = await login();
        await admin.same({ path: '/api/users/create', json: { handle: 'ann', name: 'Ann' } }, 200);
        const ann = await login('ann');
        expect((await ann.same(settings, 200)).json).toEqual({ allowKeysExposure: true });
        await write(admin, 'admin test value');
        const find = { path: base + '/find', json: { key } };
        await ann.same(find, 404);
        const old = await write(ann, 'first test value');
        await write(ann, 'second test value');
        expect((await ann.same<SavedKeys>(read, 200)).json[key][0].value).toBe('first test value');
        expect((await ann.same(view, 200)).json).toEqual({ [key]: 'second test value' });
        expect((await ann.same<Reply<'POST /api/secrets/find'>>(find, 200)).json.value).toBe('second test value');
        const previous = await ann.same<Reply<'POST /api/secrets/find'>>(
            ({ name }) => ({ path: find.path, json: { key, id: old[name] } }),
            200,
        );
        expect(previous.json.value).toBe('first test value');
        await ann.same(({ name }) => ({ path: base + '/delete', json: { key, id: old[name] } }), 204);
        const gone = await ann.same(({ name }) => ({ path: find.path, json: { key, id: old[name] } }), 200);
        expect(gone.json).toEqual({ value: '' });
        expect((await admin.same(view, 200)).json).toEqual({ [key]: 'admin test value' });
    });

    test('a damaged file gives an empty state and fails writes and lookups', async () => {
        const admin = await login();
        await admin.same({ path: '/api/users/create', json: { handle: 'bob', name: 'Bob' } }, 200);
        const bob = await login('bob');
        servers.pair.eachSide(({ dataRoot }) => fs.writeFileSync(path.join(dataRoot, 'bob/secrets.json'), '{'));
        expect((await bob.same(read, 200)).json).toEqual({});
        await bob.same(view, 500);
        for (const route of ['/find', '/write', '/rename', '/rotate', '/delete']) {
            await bob.same(
                {
                    path: base + route,
                    json: { key, id: 'missing', label: 'Work', value: 'test' },
                },
                500,
            );
        }
    });
});
