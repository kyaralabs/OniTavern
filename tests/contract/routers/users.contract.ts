import { hash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { unzipSync } from 'fflate';
import { describe, expect, test } from 'vitest';

import { ApiClient, createDataRoot, startServer } from '../../util/test-server.ts';
import { usePair } from '../util/pair.ts';
import { REFERENCE_DIRECTORY } from '../util/reference.ts';

// Two fresh logins can match even when a session issued before the upgrade no longer works.
test('a signed-in user can still save with the same cookies and CSRF token after an upgrade', async () => {
    const dataRoot = createDataRoot();
    const options = { dataRoot, env: { SILLYTAVERN_ENABLEUSERACCOUNTS: 'true' } };
    let server;
    try {
        server = await startServer({ ...options, serverDirectory: REFERENCE_DIRECTORY });
        const client = await new ApiClient(server.url).init();
        const handle = 'default-user';
        const login = await client.post('/api/users/login', { handle });
        expect(login.status).toBe(200);
        client.cookie = login.headers
            .getSetCookie()
            .map((cookie) => cookie.split(';')[0])
            .join('; ');
        await server.stop();

        server = await startServer(options);
        client.baseUrl = server.url;
        const saved = await client.post('/api/users/change-name', { handle, name: 'Ann' });
        expect(saved.status).toBe(204);
        expect(await (await client.get('/api/users/me')).json()).toMatchObject({ handle, name: 'Ann' });
    } finally {
        await server?.stop();
        fs.rmSync(dataRoot, { recursive: true, force: true });
    }
});

// Login, recovery, logout, disabled accounts and existing sessions are also exercised in access.contract.ts.
describe('public, private and administrator routes under /api/users', () => {
    const servers = usePair({ config: { enableUserAccounts: true, cors: { enabled: false } } });
    const owner = { handle: 'default-user' };
    const me = { path: '/api/users/me' };

    async function accounts(handle: string) {
        const admin = await servers.open();
        await admin.same({ path: '/api/users/login', json: owner }, 200);
        const account = { handle, name: handle, password: 'original' };
        await admin.same({ path: '/api/users/create', json: account }, 200);
        const member = await servers.open();
        await member.same({ path: '/api/users/login', json: account }, 200);
        return { admin, member, account };
    }

    test('only public routes answer before sign-in and only admin actions require an administrator', async () => {
        const visitor = await servers.open();
        const { admin, member } = await accounts('ordinary');
        await visitor.same({ method: 'OPTIONS', path: '/API/Users/List/' }, 200);
        for (const route of ['me', 'get', 'no-such-route']) {
            const options = { method: 'OPTIONS', path: '/api/users/' + route };
            await visitor.same(options, 403);
            await member.same(options, route === 'no-such-route' ? 404 : 200);
        }
        await member.same({ path: '/API/Users/Me/' }, 200);
        // The public router runs before the multipart parser. The admin router runs after it.
        const form = new FormData();
        form.set('handle', owner.handle);
        form.set('text', 'Renée Smith');
        await visitor.same({ path: '/api/users/login', form, schemaIssue: 'body.handle (expected string)' }, 400);
        await admin.same({ path: '/api/users/slugify', form }, 200);
        for (const action of ['create', 'disable', 'enable', 'promote', 'demote', 'delete', 'slugify']) {
            const path = '/api/users/' + action;
            await member.same({ path, json: {} }, 403);
        }
    });

    test('the same file address serves each account its own copy, even on OPTIONS with CORS off', async () => {
        const { admin, member, account } = await accounts('reader');
        const file = { path: '/user/files/note.txt' };
        servers.pair.eachSide(({ dataRoot }) => {
            for (const { handle } of [owner, account]) {
                fs.writeFileSync(path.join(dataRoot, handle, file.path), handle);
            }
        });
        await servers.visitor().same(file, 403);
        expect((await admin.same(file, 200)).raw.body.toString()).toBe(owner.handle);
        expect((await member.same(file, 200)).raw.body.toString()).toBe(account.handle);
        await member.same({ ...file, method: 'OPTIONS' }, 200);
        await member.same({ path: '/user/files/missing.txt', method: 'OPTIONS' }, 404);
    });

    test('name and avatar changes appear on the profile and the public list', async () => {
        const { admin, member } = await accounts('profile');
        const name = 'Zoë ☂';
        const avatar = 'data:image/png;base64,AA==';
        const rename = '/api/users/change-name';
        const picture = '/api/users/change-avatar';
        await member.same({ path: rename, json: { ...owner, name } }, 403);
        await member.same({ path: picture, json: { ...owner, avatar } }, 403);
        await member.same({ path: picture, json: { handle: 'profile', avatar: 'bad' } }, 400);
        await member.same({ path: rename, json: { handle: 'profile', name } }, 204);
        await member.same({ path: picture, json: { handle: 'profile', avatar } }, 204);
        expect((await member.same(me, 200)).json).toMatchObject({ name, avatar });
        const visitor = await servers.open();
        await visitor.same({ path: '/api/users/list', json: {} }, 200);
        await admin.same({ path: picture, json: { handle: 'profile', avatar: '' } }, 204);
        expect((await member.same<{ avatar: string }>(me, 200)).json.avatar).not.toBe(avatar);
    });

    test('a missing current password gets the same refusal as a wrong one', async () => {
        const { member, account } = await accounts('protected');
        for (const { path, field, body, status } of [
            { path: '/api/users/change-password', field: 'oldPassword', body: { handle: account.handle }, status: 403 },
            { path: '/api/users/reset-settings', field: 'password', body: {}, status: 403 },
            { path: '/api/users/reset-step2', field: 'password', body: { code: '0000' }, status: 400 },
        ]) {
            const wrong = await member.send({ path, json: { ...body, [field]: 'wrong' } });
            expect(member.compare(wrong, status).json).toEqual({ error: 'Incorrect password' });
            for (const password of [undefined, null]) {
                const { candidate } = await member.send({ path, json: { ...body, [field]: password } });
                expect(candidate.description, path).toEqual(wrong.candidate.description);
            }
        }
        await member.same(me, 200);
    });

    test('a password change keeps only the session that made it', async () => {
        const { admin, member, account } = await accounts('password');
        const other = await servers.open();
        await other.same({ path: '/api/users/login', json: account }, 200);
        const change = '/api/users/change-password';
        const json = { handle: account.handle, oldPassword: account.password, newPassword: 'new' };
        await member.same({ path: change, json: owner }, 403);
        await member.same({ path: change, json: { ...json, oldPassword: 'wrong' } }, 403);
        await member.same({ path: change, json }, 204);
        await member.same(me, 200);
        const expired = await other.same(me, 403);
        expect(expired.headers['set-cookie']).toHaveLength(2);

        const fresh = await servers.open();
        await fresh.same({ path: '/api/users/login', json: { handle: account.handle, password: 'new' } }, 200);
        await admin.same({ path: change, json: { handle: account.handle, newPassword: '' } }, 204);
        await admin.same(me, 200);
        await fresh.same(me, 403);
    });

    test('roles apply to an open session and deletion only removes files when asked', async () => {
        const { admin, member, account } = await accounts('roles');
        const json = { handle: account.handle };
        for (const action of ['disable', 'demote', 'delete']) {
            await admin.same({ path: '/api/users/' + action, json: owner }, 400);
        }
        await admin.same({ path: '/api/users/promote', json }, 204);
        await member.same({ path: '/api/users/get', json: {} }, 200);
        await member.same({ path: '/api/users/delete', json: owner }, 400);
        await admin.same({ path: '/api/users/demote', json }, 204);
        await member.same({ path: '/api/users/get', json: {} }, 403);
        await admin.same({ path: '/api/users/disable', json }, 204);
        await admin.same({ path: '/api/users/list', json: {} }, 200);
        await admin.same({ path: '/api/users/get', json: {} }, 200);

        servers.pair.eachSide(({ dataRoot }) =>
            fs.writeFileSync(path.join(dataRoot, account.handle, 'keep.txt'), 'keep'),
        );
        const folder = path.join(servers.pair.candidate.dataRoot, account.handle);
        await admin.same({ path: '/api/users/delete', json }, 204);
        expect(fs.readFileSync(path.join(folder, 'keep.txt'), 'utf8')).toBe('keep');
        await servers.pair.sameData();
        await admin.same({ path: '/api/users/create', json: account }, 200);
        await admin.same({ path: '/api/users/delete', json: { ...json, purge: true } }, 204);
        expect(fs.existsSync(folder)).toBe(false);
    });

    test('an account reset needs the password and a single-use code and removes more than a settings reset', async () => {
        const { member, account } = await accounts('reset');
        const { password } = account;
        servers.pair.eachSide(({ dataRoot }) => {
            const folder = path.join(dataRoot, account.handle);
            fs.writeFileSync(path.join(folder, 'settings.json'), '{"custom":true}');
            fs.writeFileSync(path.join(folder, 'keep.txt'), 'keep');
        });
        const folder = path.join(servers.pair.candidate.dataRoot, account.handle);
        const settings = '/api/users/reset-settings';
        await member.same({ path: settings, json: { password: 'wrong' } }, 403);
        await member.same({ path: settings, json: { password } }, 204);
        expect(fs.existsSync(path.join(folder, 'keep.txt'))).toBe(true);
        await servers.pair.sameData();

        await member.same({ path: '/api/users/reset-step1', json: {} }, 204);
        const pattern = /account reset code is: (\d{6})/;
        for (const side of [servers.pair.reference, servers.pair.candidate]) {
            await expect.poll(() => side.server.readOutput()).toMatch(pattern);
        }
        const reset = '/api/users/reset-step2';
        await member.same({ path: reset, json: { password: 'wrong', code: '0000' } }, 400);
        await member.same({ path: reset, json: { password, code: '0000' } }, 400);
        for (const status of [204, 400]) {
            await member.same((side) => {
                const match = pattern.exec(side.server.readOutput());
                if (!match) throw new Error(`Missing reset code from the ${side.name} server`);
                return { path: reset, json: { password, code: match[1] } };
            }, status);
        }
        expect(fs.existsSync(path.join(folder, 'keep.txt'))).toBe(false);
        await member.same(me, 200);
    });

    test('backups stream the requested account and leave out keys and their migration copies', async () => {
        const { admin, member, account } = await accounts('archive');
        const backup = '/api/users/backup';
        await member.same({ path: backup, json: owner }, 403);
        await admin.same({ path: backup, json: { handle: 'absent' } }, 404);
        servers.pair.eachSide(({ dataRoot }) => {
            const folder = path.join(dataRoot, account.handle);
            // An account from before MovingUI was removed still has that folder.
            fs.mkdirSync(path.join(folder, 'movingUI'), { recursive: true });
            fs.writeFileSync(path.join(folder, 'movingUI/old.json'), '{}');
            fs.writeFileSync(path.join(folder, 'stats.json'), '{"timestamp": 1}');
            fs.writeFileSync(path.join(folder, 'secrets.json'), '{}');
            fs.writeFileSync(path.join(folder, 'backups/secrets_migration_1.json'), '{}');
        });
        for (const visitor of [member, admin]) {
            const archive = await visitor.same(
                {
                    path: backup,
                    json: { handle: account.handle },
                    // ZIP timestamps differ. Compare every entry by name and uncompressed bytes.
                    describeBody: (body) =>
                        Object.fromEntries(
                            Object.entries(unzipSync(body)).map(([name, bytes]) => [name, hash('sha256', bytes)]),
                        ),
                    settle(answer) {
                        if (!answer.headers) throw new Error('Missing backup response headers');
                        const disposition = answer.headers['content-disposition'];
                        disposition[0] = disposition[0].replace(/\d{8}-\d{6}(?=\.zip"$)/, '<timestamp>');
                        return answer;
                    },
                },
                200,
            );
            expect(archive.headers['content-disposition']).toEqual(['attachment; filename="archive-<timestamp>.zip"']);
            expect(Object.keys(archive.body)).toContain('movingUI/old.json');
            expect(archive.body['stats.json']).toBe(hash('sha256', '{"timestamp": 1}'));
            expect(archive.body['secrets.json']).toBeUndefined();
            expect(archive.body['backups/secrets_migration_1.json']).toBeUndefined();
        }
    });
});
