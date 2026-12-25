/**
 * What every request goes through around the routes, with the default config: the headers, the pages and the
 * static files, the session cookie, the CSRF check, how a body is read, and what an unknown path or method gets.
 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import zlib from 'node:zlib';
import { beforeAll, describe, expect, test } from 'vitest';

import { completionRoute, groupDetails, responses, type Reply } from '../../shared/contracts/responses.ts';
import { settingsSchema } from '../../shared/contracts/settings.ts';
import { createBackgroundFolder, formWithFile, GOLDEN, keepStartupSnapshot, recoveryCodes } from './util/fixtures.ts';
import { sendRequest, type Exchange } from './util/http.ts';
import { provider } from './util/outbound.ts';
import { oldPage, usePair, type RequestSpec, type Visitor } from './util/pair.ts';

function responseHeader(exchange: Exchange, header: string) {
    const field = exchange.headers?.find(([key]) => key.toLowerCase() === header.toLowerCase());
    if (!field) throw new Error(`Missing response header ${header}`);
    return field[1];
}

/** Sends a request written by hand, for what `node:http` does not let a client send. */
function firstLineOf(url: string, request: string): Promise<string> {
    const { hostname, port } = new URL(url);
    return new Promise((resolve, reject) => {
        let answer = '';
        const socket = net.connect(Number(port), hostname.replace(/^\[|\]$/g, ''), () => socket.write(request));
        socket.on('data', (data) => (answer += data));
        socket.on('error', reject);
        socket.on('close', () => resolve(answer.split('\r\n')[0]));
    });
}

describe('the default config, on the golden data', () => {
    const servers = usePair({ userTemplate: GOLDEN });
    beforeAll(() => servers.pair.eachSide(keepStartupSnapshot));

    describe('pages and static files', () => {
        test('the app page, with every header it carries', async () => {
            const answer = await servers.visitor().same(oldPage(), 200);
            expect(answer.headers['content-type']).toEqual(['text/html; charset=UTF-8']);
            // A session starts when something is kept in it, not at the first request.
            expect(answer.headers['set-cookie']).toBeUndefined();
        });

        test.for(['br', 'gzip', 'deflate', 'gzip, br', 'identity', 'br;q=0.1, gzip'])(
            'the app page, for a browser that accepts %s',
            async (encoding) => {
                await servers.visitor().same(oldPage('/', { 'accept-encoding': encoding }), 200);
            },
        );

        test('the app page again, when the browser has it', async () => {
            const visitor = servers.visitor();
            const first = await visitor.send(oldPage());
            const header = (name: 'reference' | 'candidate', header: string) =>
                responseHeader(first[name].exchange, header);

            await visitor.same(
                (side) => ({
                    path: side.name === 'reference' ? '/' : '/old',
                    headers: { 'if-none-match': header(side.name, 'ETag') },
                }),
                304,
            );
            const byDate = await visitor.send(
                oldPage('/', { 'if-modified-since': header('reference', 'Last-Modified') }),
            );
            expect(byDate.reference.description.status).toBe(304);
            expect(byDate.candidate.description).toEqual(first.candidate.description);
            await visitor.same(oldPage('/', { 'if-none-match': '"other"' }), 200);
        });

        test.for([
            ['GET', '/index.html', 200],
            ['GET', '/favicon.ico', 200],
            ['HEAD', '/favicon.ico', 200],
            ['GET', '/css/st-tailwind.css', 200],
            ['GET', '/script.js', 200],
            ['GET', '/img/ai4.png', 200],
            ['GET', '/locales/fr-fr.json', 200],
            ['GET', '/robots.txt', 200],
            ['GET', '/manifest.json', 200],
            // A folder: sent to the same path with a slash, where there is no index.
            ['GET', '/scripts', 301],
            ['GET', '/scripts/', 404],
            ['GET', '/scripts?x=1', 301],
            ['GET', '/no-such-file.js', 404],
            ['GET', '/no-such-folder/', 404],
            ['HEAD', '/no-such-file.js', 404],
            // Out of the public folder.
            ['GET', '/../package.json', 404],
            ['GET', '/%2e%2e/package.json', 400],
            ['GET', '/..%2fpackage.json', 404],
            ['GET', '/css/../../package.json', 404],
            ['GET', '/css/%2e%2e/%2e%2e/package.json', 400],
            ['GET', '/scripts/%00', 404],
            ['GET', '/%', 404],
            ['GET', '/login', 302],
            ['GET', '/login?noauto=true', 302],
            ['GET', '/callback', 307],
            ['HEAD', '/CALLBACK/Open%20Router/?code=one&state=two', 307],
            ['GET', '/callback/%GG', 400, 'params (invalid encoding)'],
            ['GET', '/callback/openrouter?code=abc&state=x%20y', 307],
            ['GET', '/callback/open%20router/extra', 404],
        ])('%s %s', async ([method, target, status, issue]) => {
            await servers
                .visitor()
                .same(
                    { method: String(method), path: String(target), schemaIssue: issue ? String(issue) : undefined },
                    Number(status),
                );
        });

        test('the old page on HEAD and on return from OpenRouter', async () => {
            const visitor = servers.visitor();
            await visitor.same(oldPage('/', undefined, 'HEAD'), 200);
            await visitor.same(oldPage('/?source=openrouter&query=code%3D1'), 200);
        });

        test.for<[string, string, number]>([
            ['/next?no-css&x=a%2Bb&x=c', '/?no-css&x=a%2Bb&x=c', 302],
            ['/next/login?noauto=true', '/login?noauto=true', 302],
            ['/old/login?lang=en&noauto=true', '/old?lang=en', 302],
            ['/next/callback/openrouter?code=a%2Bb', '/callback/openrouter?code=a%2Bb', 302],
            ['/old/callback/openrouter?code=a%2Bb', '/old?source=openrouter&query=code%3Da%252Bb', 307],
        ])('redirects %s to %s', async ([from, to, status]) => {
            const response = await sendRequest(servers.pair.candidate.url, { method: 'GET', path: from, headers: {} });
            expect(response.status).toBe(status);
            expect(responseHeader(response, 'Location')).toBe(to);
        });

        test('a part of a static file', async () => {
            const visitor = servers.visitor();
            await visitor.same({ path: '/script.js', headers: { range: 'bytes=0-99' } }, 206);
            await visitor.same({ path: '/script.js', headers: { range: 'bytes=-50' } }, 206);
            await visitor.same({ path: '/script.js', headers: { range: 'bytes=999999999-' } }, 416);
            await visitor.same({ path: '/script.js', headers: { range: 'lines=1-2' } }, 200);
        });

        test.for(['identity', 'gzip', 'br', 'br;q=0.5, gzip', '*', 'zstd'])(
            'the libraries of the browser code, for a browser that accepts %s',
            async (encoding) => {
                const visitor = servers.visitor();
                const first = await visitor.send({ path: '/lib.js', headers: { 'accept-encoding': encoding } });
                visitor.compare(first, 200);

                const etag = (name: 'reference' | 'candidate') => responseHeader(first[name].exchange, 'ETag');
                await visitor.same(
                    (side) => ({
                        path: '/lib.js',
                        headers: { 'accept-encoding': encoding, 'if-none-match': etag(side.name) },
                    }),
                    304,
                );
            },
        );

        test('the version', async () => {
            // The checkout of the reference is inside this repository, so both servers read the commit and the
            // branch from the same place, and say the same.
            await servers.visitor().same({ path: '/version' }, 200);
            await servers.visitor().same({ method: 'HEAD', path: '/version' }, 200);
        });
    });

    // Every registered route must have a successful exchange, even when the ordinary
    // probes for it only cover failures. The visitor checks the actual response schema.
    test.for(Object.keys(responses))('web request %s matches its contract', async (route) => {
        const [method, path] = route.split(' ');
        const visitor = await servers.open();
        const request: RequestSpec = { method, path, headers: { 'accept-encoding': 'gzip' } };
        if (route === 'POST /api/users/login' || route === 'POST /api/users/recover-step1')
            request.json = { handle: 'default-user' };
        if (route === 'POST /api/users/recover-step2') {
            const handle = 'default-user';
            const codes = await recoveryCodes(servers.pair, visitor, handle);
            await visitor.same(
                ({ name }) => ({ ...request, json: { handle, code: codes[name], newPassword: '' } }),
                204,
            );
            return;
        }
        if (route === 'POST /api/themes/save') request.json = { name: 'Evening', font_scale: 1.1 };
        if (route === 'POST /api/themes/delete') {
            request.json = { name: 'Evening' };
            await visitor.same({ path: '/api/themes/save', json: request.json }, 200);
        }
        if (route === 'POST /api/quick-replies/save') request.json = { name: 'Greetings', version: 2, qrList: [] };
        if (route === 'POST /api/quick-replies/delete') request.json = { name: 'Greetings' };
        if (route === 'POST /api/presets/save' || route === 'POST /api/presets/delete') {
            const identity = { apiId: 'openai', name: 'Preview' };
            const preset = { ...identity, preset: { temperature: 0.8 } };
            if (route === 'POST /api/presets/delete') {
                await visitor.same({ path: '/api/presets/save', json: preset }, 200);
                request.json = identity;
            } else request.json = preset;
        }
        if (route === 'POST /api/presets/restore') request.json = { apiId: 'reasoning', name: 'DeepSeek' };
        // The successful /find responses are checked in routers/secrets.contract.ts
        // with allowKeysExposure enabled. The default configuration must refuse the same call.
        if (route === 'POST /api/secrets/find') {
            await visitor.same({ ...request, json: { key: 'vertexai_service_account_json' } }, 403);
            return;
        }
        if (route === 'POST /api/secrets/write')
            request.json = { key: 'vertexai_service_account_json', value: 'sample', label: 'Preview' };
        if (
            route === 'POST /api/secrets/delete' ||
            route === 'POST /api/secrets/rotate' ||
            route === 'POST /api/secrets/rename'
        ) {
            const key = 'vertexai_service_account_json';
            const write = '/api/secrets/write';
            const saved = await visitor.send({ path: write, json: { key, value: 'sample' } });
            visitor.compare(saved, 200);
            if (route === 'POST /api/secrets/rotate')
                await visitor.same({ path: write, json: { key, value: 'other' } }, 200);
            const label = route === 'POST /api/secrets/rename' ? 'Renamed' : undefined;
            // Each server generates its own ID. Use it before the comparison masks it.
            await visitor.same(({ name }) => {
                const { id } = JSON.parse(String(saved[name].exchange.body));
                return { ...request, json: { key, id, label } };
            }, 204);
            return;
        }
        if (route === 'POST /api/openrouter/credits' || route === 'POST /api/nanogpt/credits') {
            const key = 'api_key_' + path.split('/')[2];
            await visitor.same({ path: '/api/secrets/write', json: { key, value: 'sample' } }, 200);
            servers.pair.answerOutbound(
                provider({
                    'GET /api/v1/credits': [200, { data: { total_credits: 10, total_usage: 1 } }],
                    'POST /api/check-balance': [200, { usd_balance: 9, nano_balance: 0 }],
                    'GET /api/subscription/v1/usage': [200, { active: true, weeklyInputTokens: { used: 50 } }],
                }),
            );
        }
        if (route === 'POST /api/worldinfo/edit' || route === 'POST /api/worldinfo/delete') {
            const name = 'Preview';
            const book = { name, data: { entries: {} } };
            if (route === 'POST /api/worldinfo/delete') {
                await visitor.same({ path: '/api/worldinfo/edit', json: book }, 200);
                request.json = { name };
            } else request.json = book;
        }
        if (route === 'POST /api/worldinfo/rename') {
            const book = { name: 'Moving book', data: { entries: {} } };
            const edit = '/api/worldinfo/edit';
            await visitor.same({ path: edit, json: book }, 200);
            // The reference uses two requests to rename. Compare both the reply and the saved files.
            const newName = 'Moved book';
            const { candidate, reference } = await visitor.send(({ name }) =>
                name === 'candidate'
                    ? { path, json: { ...book, newName } }
                    : { path: edit, json: { ...book, name: newName } },
            );
            expect(reference.description.status).toBe(200);
            expect(candidate.description).toMatchObject({ status: 200, body: reference.description.body });
            await visitor.send(({ name }) =>
                name === 'candidate'
                    ? { path: '/api/worldinfo/get', json: { name: newName } }
                    : { path: '/api/worldinfo/delete', json: { name: book.name } },
            );
            return;
        }
        if (route === 'POST /api/worldinfo/import') request.form = formWithFile('Preview.json', '{"entries":{}}');
        if (route === 'POST /api/worldinfo/get') {
            request.json = { name: 'Lumen Atlas' };
            const { json } = await visitor.same(request, 200);
            // Reordering entry fields changes the hashes stored with sticky and cooldown effects.
            expect(JSON.stringify(responses[route].shape.body.parse(json))).toBe(JSON.stringify(json));
            return;
        }
        if (route === 'POST /api/openrouter/models/providers' || route === 'POST /api/nanogpt/models/providers') {
            const openRouter = route === 'POST /api/openrouter/models/providers';
            const endpoints = [{ provider_name: 'OpenAI' }, {}];
            const nano = { supportsProviderSelection: true, providers: [{ provider: 'openai' }] };
            servers.pair.answerOutbound(
                provider({
                    'GET /api/v1/models/openai/gpt-5/endpoints': [200, { data: { endpoints } }],
                    'GET /api/models/openai%2Fgpt-5/providers': [200, nano],
                }),
            );
            request.json = { model: 'openai/gpt-5' };
            const { json } = await visitor.same(request, 200);
            expect(json).toEqual(
                openRouter ? ['OpenAI', null] : { supportsProviderSelection: true, providers: ['openai'] },
            );
            return;
        }
        if (route === 'POST /api/avatars/upload') {
            const image = fs.readFileSync(`${GOLDEN}/User Avatars/persona-ivy.png`);
            request.form = formWithFile('avatar.png', image, { overwrite_name: 'persona-preview.png' });
        }
        if (route === 'POST /api/avatars/delete') request.json = { avatar: 'persona-wren.png' };
        if (route === 'POST /api/characters/all') {
            // The reference only returns full cards. The picker must have the same flags and sort keys.
            const full = await visitor.same<Reply<typeof route>>(request, 200);
            const { candidate } = await visitor.send({ ...request, path: path + '?compact=true' });
            expect(candidate.description.body?.json).toMatchObject(
                full.json.map(({ name, avatar, date_added, date_last_chat, fav }) => ({
                    name,
                    avatar,
                    date_added,
                    date_last_chat,
                    ...(fav !== undefined && { fav }),
                })),
            );
            return;
        }
        if (route === 'POST /api/characters/get') request.json = { avatar_url: 'Vela.png' };
        if (route === 'POST /api/characters/create') request.json = { ch_name: 'Lark' };
        if (route === 'POST /api/characters/edit')
            request.json = { avatar_url: 'Vela.png', ch_name: 'Vela', description: 'Pilot' };
        if (route === 'POST /api/characters/edit-avatar') {
            const image = fs.readFileSync(`${GOLDEN}/User Avatars/persona-ivy.png`);
            request.form = formWithFile('avatar.png', image, { avatar_url: 'Flick.png' });
        }
        if (route === 'POST /api/characters/rename') request.json = { avatar_url: 'Cora.png', new_name: 'Scout' };
        if (route === 'POST /api/characters/duplicate') request.json = { avatar_url: 'Bram.png' };
        if (route === 'POST /api/characters/delete') request.json = { avatar_url: 'Nell.png' };
        if (route === 'POST /api/characters/import')
            request.form = formWithFile('finch.yml', 'name: Finch\ngreeting: Hello', { file_type: 'yml' });
        if (route === 'POST /api/characters/export') request.json = { avatar_url: 'Mira.png', format: 'png' };
        if (route === 'POST /api/content/importurl' || route === 'POST /api/content/importuuid') {
            const id = '7adb0ed8-d818-55c8-20b3-506980fb40f0';
            const data = { character: { data: { name: 'Mira' } } };
            servers.pair.answerOutbound(provider({ [`GET /api/export/character/${id}/v2`]: [200, data] }));
            request.json = { url: route === 'POST /api/content/importurl' ? 'https://pygmalion.chat/' + id : id };
        }
        if (route === 'POST /api/characters/merge-attributes') request.json = { avatar: 'Bram.png', chat: 'Preview' };
        if (route === 'POST /api/groups/all') {
            // Check the editor's schema before the comparison masks timestamps in the list.
            const { raw } = await visitor.same({ method, path }, 200);
            const groups = responses[route].shape.body.parse(JSON.parse(raw.body.toString()));
            for (const group of groups) expect(groupDetails.parse(group)).toEqual(group);
            return;
        }
        if (route === 'POST /api/groups/create')
            request.json = { name: 'Preview', members: ['Vela.png'], chats: [11, '12'], chat_id: 11 };
        if (route === 'POST /api/groups/edit') request.json = { id: 8, members: ['Vela.png'], generation_mode: '1' };
        if (route === 'POST /api/groups/delete') {
            await visitor.same({ path: '/api/groups/edit', json: { id: 'Disposable', chats: [] } }, 200);
            request.json = { id: 'Disposable' };
        }
        if (route === 'POST /api/files/upload' || route === 'POST /api/files/delete') {
            const json = { name: 'note.txt', data: Buffer.from('Hello').toString('base64') };
            if (route === 'POST /api/files/delete') {
                const uploaded = await visitor.same<Reply<'POST /api/files/upload'>>(
                    { path: '/api/files/upload', json },
                    200,
                );
                request.json = uploaded.json;
            } else request.json = json;
        }
        if (route === 'POST /api/backends/kobold/embed') {
            const data = [{ index: 0, embedding: [1, 0] }];
            servers.pair.answerOutbound(
                provider({ 'POST /api/extra/embeddings': [200, { model: 'directions', data }] }),
            );
            request.json = { server: 'http://kobold.test:5001', items: ['east'] };
        }
        if (path.startsWith('/api/vector/')) {
            const collectionId = 'Preview';
            const options = { source: 'koboldcpp', model: 'directions', embeddings: { east: [1, 0] } };
            const json = { ...options, collectionId, items: [{ hash: 11, index: 0, text: 'east' }] };
            if (route !== 'POST /api/vector/insert') await visitor.same({ path: '/api/vector/insert', json }, 200);
            if (route === 'POST /api/vector/query-multi')
                request.json = { ...options, collectionIds: [collectionId], searchText: 'east' };
            else if (route === 'POST /api/vector/query')
                request.json = { ...options, collectionId, searchText: 'east' };
            else if (route === 'POST /api/vector/delete') request.json = { ...options, collectionId, hashes: [11] };
            else if (route === 'POST /api/vector/list') request.json = { ...options, collectionId };
            else if (route === 'POST /api/vector/purge') request.json = { collectionId };
            else request.json = json;
        }
        if (route === 'POST /api/images/upload' || route === 'POST /api/images/delete') {
            const image = fs.readFileSync(`${GOLDEN}/user/images/Mira/sketch.png`, 'base64');
            const json = { image, format: 'png', ch_name: 'Vela' };
            if (route === 'POST /api/images/delete') {
                const uploaded = await visitor.same<Reply<'POST /api/images/upload'>>(
                    { path: '/api/images/upload', json: { ...json, filename: 'preview' } },
                    200,
                );
                request.json = uploaded.json;
            } else request.json = json;
        }
        if (path.startsWith('/api/backgrounds/') || path.startsWith('/api/image-metadata/')) {
            const bg = 'Preview.png';
            const folders = path.startsWith('/api/image-metadata/folders/');
            const assignment = path.endsWith('/assign') || path.endsWith('/unassign');
            if (!folders || assignment) {
                const form = formWithFile(bg, fs.readFileSync(`${GOLDEN}/user/images/Mira/sketch.png`));
                if (route === 'POST /api/backgrounds/upload') request.form = form;
                else await visitor.same({ path: '/api/backgrounds/upload', form }, 200);
            }
            if (route === 'POST /api/backgrounds/folders') await createBackgroundFolder(visitor, 'Gallery', bg);
            if (route === 'POST /api/backgrounds/rename') request.json = { old_bg: bg, new_bg: 'Renamed.png' };
            if (route === 'POST /api/backgrounds/delete') request.json = { bg };
            if (route === 'POST /api/image-metadata/all') request.json = { prefix: 'backgrounds/' };
            if (route === 'POST /api/image-metadata/folders/create') request.json = { name: 'Preview' };
            else if (folders) {
                const ids = await createBackgroundFolder(
                    visitor,
                    'Gallery',
                    path.endsWith('/unassign') ? bg : undefined,
                );
                const change = (fields: object = {}) =>
                    visitor.same(({ name }) => ({ ...request, json: { id: ids[name], ...fields } }), 200);
                if (assignment) await change({ paths: [`backgrounds/${bg}`] });
                else if (path.endsWith('/update')) await change({ name: 'Renamed' });
                else await change();
                return;
            }
        }
        if (route === 'POST /api/backups/chat/get' || route === 'POST /api/backups/chat/download') {
            const name = 'chat_preview.jsonl';
            servers.pair.eachSide(({ userDirectory }) => {
                fs.copyFileSync(`${GOLDEN}/chats/Mira/Mira - long logbook.jsonl`, `${userDirectory}/backups/${name}`);
            });
            if (route === 'POST /api/backups/chat/download') request.json = { name };
        }
        if (route === 'POST /api/chats/recent') request.json = { max: 10 };
        if (route === 'POST /api/chats/search') request.json = { avatar_url: 'Mira.png', query: 'storm gulls' };
        if (route === 'POST /api/chats/export') {
            request.json = {
                avatar_url: 'Mira.png',
                file: 'Mira - long logbook.jsonl',
                format: 'jsonl',
                exportfilename: 'Mira.jsonl',
            };
        }
        if (route === 'POST /api/chats/rename' || route === 'POST /api/chats/delete') {
            const avatar_url = 'Vela.png';
            const file_name = 'Preview action';
            await visitor.same(
                { path: '/api/chats/save', json: { avatar_url, file_name, chat: [{ chat_metadata: {} }] } },
                200,
            );
            request.json =
                route === 'POST /api/chats/rename'
                    ? { avatar_url, original_file: file_name + '.jsonl', renamed_file: 'Renamed.jsonl' }
                    : { avatar_url, chatfile: file_name + '.jsonl' };
        }
        if (route === 'POST /api/chats/get') {
            request.json = { avatar_url: 'Mira.png', file_name: 'Mira - 2025-06-01@18h30m00s' };
        }
        if (route === 'POST /api/chats/group/get') {
            request.headers = { 'x-chat-revision': '1' };
            request.json = { id: '1650000000001' };
        }
        if (route === 'POST /api/chats/group/import')
            request.form = formWithFile('crew.jsonl', '{"chat_metadata":{}}\n{"name":"Cora","mes":"Ready"}');
        if (route === 'POST /api/chats/group/delete') request.json = { id: '1650000000002' };
        if (route === 'POST /api/chats/save' || route === 'POST /api/chats/group/save') {
            const target =
                route === 'POST /api/chats/save' ? { avatar_url: 'Vela.png', file_name: 'Preview' } : { id: 'Preview' };
            request.headers = { 'x-chat-revision': '1' };
            request.json = { ...target, chat: [{ chat_metadata: { integrity: 'preview' } }] };
        }
        if (route === 'POST /api/chats/patch') {
            const header = { chat_metadata: { integrity: 'preview' } };
            const headers = { 'x-chat-revision': '1' };
            for (const target of [{ avatar_url: 'Vela.png', file_name: 'Append' }, { id: 'Append' }]) {
                const savePath = 'id' in target ? '/api/chats/group/save' : '/api/chats/save';
                const save = { path: savePath, headers, json: { ...target, chat: [header] } };
                const initial = await visitor.same(save, 200);
                // The reference predates patch. Append the same message there with a full save.
                const revision = responseHeader(initial.raw, 'X-Chat-Revision');
                const messages = [{ name: 'Ivy', mes: 'Hello' }];
                const { candidate, reference } = await visitor.send(({ name }) =>
                    name === 'candidate'
                        ? { path, headers, json: { ...target, header, revision, count: 0, offset: 0, messages } }
                        : { ...save, json: { ...target, chat: [header, ...messages] } },
                );
                expect(reference.description.status).toBe(200);
                expect(candidate.description).toMatchObject({ status: 200, body: reference.description.body });
            }
            return;
        }
        if (route === 'POST /api/backends/chat-completions/status') {
            const data = [
                { id: 'model-1', context_length: 8192, pricing: { prompt: '0.01', input_cache_write: null } },
            ];
            servers.pair.answerOutbound(provider({ 'GET /v1/models': [200, { data }] }));
            request.json = { chat_completion_source: 'openai', reverse_proxy: 'https://proxy.example/v1' };
            const { json } = await visitor.same(request, 200);
            expect(responses[route].shape.body.parse(json)).toMatchObject({
                data: [{ id: 'model-1', context_length: 8192, pricing: { prompt: '0.01' } }],
            });
            return;
        }
        if (route === completionRoute) {
            servers.pair.answerOutbound(
                provider({ 'POST /v1/chat/completions': [200, { choices: [{ message: { content: 'Hi' } }] }] }),
            );
            request.json = {
                chat_completion_source: 'custom',
                custom_url: 'http://provider.example/v1',
                custom_include_headers: 'user-agent: Scripted client\nx-title: My app',
                model: 'model-1',
                messages: [{ role: 'user', content: 'Hello' }],
            };
        }
        if (route === 'POST /api/settings/save') {
            // A save replaces the whole file. Write back the settings of this disposable user.
            const loaded = await visitor.same<Reply<'POST /api/settings/get'>>(
                { method: 'POST', path: '/api/settings/get' },
                200,
            );
            request.json = settingsSchema.parse(JSON.parse(loaded.json.settings));
        }
        const result = await visitor.same(request);
        expect(result.status).toBeGreaterThanOrEqual(200);
        expect(result.status).toBeLessThan(300);
    });

    describe('the session and the CSRF check', () => {
        test('a visitor gets a token and uses it', async () => {
            const visitor = servers.visitor();
            const first = await visitor.same({ path: '/csrf-token' }, 200);
            // The session cookie and its signature.
            expect(first.headers['set-cookie']).toHaveLength(2);
            // The token is kept in the session: asking again changes neither.
            const second = await visitor.same({ path: '/csrf-token' }, 200);
            expect(second.headers['set-cookie']).toBeUndefined();
            await visitor.same({ path: '/api/settings/get', json: {} }, 200);
        });

        test('a request without the token, or with a wrong one', async () => {
            const visitor = await servers.open();
            const refused = await visitor.same({ path: '/api/settings/get', json: {}, csrf: false }, 403);
            // Before the body is read: one that cannot be read changes nothing.
            const unsound = { body: '{"a":', headers: { 'content-type': 'application/json' }, csrf: false };
            expect((await visitor.same({ path: '/api/settings/get', ...unsound }, 403)).body).toEqual(refused.body);
            await visitor.same({ path: '/api/settings/get', json: {}, headers: { 'x-csrf-token': 'wrong' } }, 403);
            await visitor.same({ path: '/api/settings/get', json: {}, headers: { 'x-csrf-token': '' } }, 403);
            await visitor.same(
                { path: '/api/settings/get', json: {}, headers: { 'x-csrf-token': '0'.repeat(64) } },
                403,
            );
            // The token of a session is of no use without the cookie of that session.
            await visitor.same({ path: '/api/settings/get', json: {}, cookies: false }, 403);
            // Nor is a token that this server never gave.
            await servers.visitor().same({ path: '/api/settings/get', json: {} }, 403);
            // A page that is not there is refused before it is looked for.
            await visitor.same({ method: 'POST', path: '/no-such-route', csrf: false }, 403);
            await visitor.same({ method: 'PUT', path: '/api/settings/get', json: {}, csrf: false }, 403);
            await visitor.same({ method: 'DELETE', path: '/index.html', csrf: false }, 403);
        });

        test('a cookie that was changed', async () => {
            const visitor = await servers.open();
            await visitor.same({ path: '/api/settings/get', json: {}, headers: { cookie: 'session-x=abc' } }, 403);
            await visitor.same(oldPage('/', { cookie: 'a=1; =; session' }), 200);
        });

        test('the ping that keeps a session alive', async () => {
            const visitor = await servers.open();
            await visitor.same({ method: 'POST', path: '/api/ping' }, 204);
            await visitor.same({ method: 'POST', path: '/api/ping?extend=1' }, 204);
            await visitor.same({ method: 'GET', path: '/api/ping' }, 404);
        });
    });

    describe('how a body is read', () => {
        // The route that saves the settings stores the body it gets, whatever it holds, so what both servers made
        // of a body is in the answer of the next request and in their data folders.
        const save = '/api/settings/save';
        const refuse = '/api/settings/get';

        async function expectStored(visitor: Visitor, request: Omit<RequestSpec, 'path'>, stored: unknown) {
            await visitor.same({ path: save, ...request }, 200);
            const settings = await visitor.same<Reply<'POST /api/settings/get'>>(
                { path: '/api/settings/get', json: {} },
                200,
            );
            expect(JSON.parse(settings.json.settings)).toEqual(stored);
        }

        test('settings that cannot be written: the answer says so', async () => {
            const visitor = await servers.open();
            const file = (side: { userDirectory: string }) => path.join(side.userDirectory, 'settings.json');
            // With a folder where the file is, the server cannot put the new settings there.
            servers.pair.eachSide((side) => {
                fs.renameSync(file(side), `${file(side)}.kept`);
                fs.mkdirSync(file(side));
            });
            try {
                await visitor.same({ path: save, json: { a: 1 } }, 500);
            } finally {
                servers.pair.eachSide((side) => {
                    fs.rmdirSync(file(side));
                    fs.renameSync(`${file(side)}.kept`, file(side));
                });
            }
        });

        test('JSON', async () => {
            const visitor = await servers.open();
            const value = { a: 1, b: { c: ['d', null, 2.5] }, 'é ☂': 'Zoë', empty: '' };
            const typed = (type: string) => ({ body: JSON.stringify(value), headers: { 'content-type': type } });

            await expectStored(visitor, { json: value }, value);
            await visitor.same({ path: save, json: [1, 2], schemaIssue: 'body (expected object)' }, 200);
            servers.pair.eachSide(({ name, userDirectory }) => {
                const saved = JSON.parse(fs.readFileSync(path.join(userDirectory, 'settings.json'), 'utf8'));
                expect(saved).toEqual(name === 'reference' ? [1, 2] : value);
            });
            await expectStored(visitor, typed('application/json; charset=utf-8'), value);
            await expectStored(visitor, typed('application/JSON'), value);
            await expectStored(
                visitor,
                { body: ` ${JSON.stringify(value)} `, headers: typed('application/json').headers },
                value,
            );
            await expectStored(
                visitor,
                {
                    body: Buffer.from(`\ufeff${JSON.stringify(value)}`, 'utf16le'),
                    headers: { 'content-type': 'application/json; charset=utf-16le' },
                },
                value,
            );
            // Written out, because an object written in JavaScript with this key has no such key.
            const named = '{"__proto__":{"x":1},"constructor":{"y":2}}';
            await expectStored(visitor, { body: named, headers: typed('application/json').headers }, JSON.parse(named));
            // A body that is not said to be JSON or a form is not read.
            await expectStored(visitor, typed('text/plain'), {});
            await expectStored(visitor, typed('application/vnd.api+json'), {});
            await expectStored(visitor, { body: JSON.stringify(value) }, {});
            await expectStored(visitor, { method: 'POST' }, {});
            await expectStored(visitor, { body: '', headers: { 'content-type': 'application/json' } }, {});
        });

        test('JSON that is not sound', async () => {
            const visitor = await servers.open();
            const post = (body: string | Buffer, type = 'application/json') => ({
                path: refuse,
                body,
                headers: { 'content-type': type },
            });
            await visitor.same(post('{"a":'), 400);
            await visitor.same(post('"text"'), 400);
            await visitor.same(post('12'), 400);
            await visitor.same(post('null'), 400);
            await visitor.same(post('{}', 'application/json; charset=iso-8859-1'), 415);
        });

        test('a compressed body', async () => {
            const visitor = await servers.open();
            const value = { a: 'b'.repeat(1000) };
            const json = Buffer.from(JSON.stringify(value));
            const post = (body: Buffer, encoding: string) => ({
                body,
                headers: { 'content-type': 'application/json', 'content-encoding': encoding },
            });
            await expectStored(visitor, post(zlib.gzipSync(json), 'gzip'), value);
            await expectStored(visitor, post(zlib.deflateSync(json), 'deflate'), value);
            await expectStored(visitor, post(zlib.gzipSync(json), 'GZIP'), value);
            await visitor.same({ path: refuse, ...post(zlib.brotliCompressSync(json), 'br') }, 415);
            await visitor.same({ path: refuse, ...post(json, 'gzip') }, 400);
            await visitor.same({ path: refuse, ...post(json, 'zstd') }, 415);
        });

        test('the default limit counts decompressed bytes, with room for larger settings', async () => {
            const visitor = await servers.open();
            const json = '{}'.padEnd(8 * 1024 * 1024);
            const headers = { 'content-type': 'application/json', 'content-encoding': 'gzip' };
            const below = zlib.gzipSync(json);
            const above = zlib.gzipSync(json + ' ');
            await visitor.same({ path: '/api/ping', headers, body: below }, 204);
            const result = await visitor.same({ path: '/api/ping', headers, body: above }, 413);
            expect(result.text).toBe('Request body exceeds the 8 MiB limit.');
            await visitor.same({ path: '/API/Settings//Save/?a=1', headers, body: above }, 200);
        });

        test('a form', async () => {
            const visitor = await servers.open();
            const post = (body: string) => ({ body, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
            await expectStored(visitor, post('a=1&b[c]=2&d[]=3&d[]=4&e=x+y%20z&f=Zo%C3%AB'), {
                a: '1',
                b: { c: '2' },
                d: ['3', '4'],
                e: 'x y z',
                f: 'Zoë',
            });
            await expectStored(visitor, post('a=1&a=2&b[0]=x&b[2]=y'), { a: ['1', '2'], b: ['x', 'y'] });
            await expectStored(visitor, post('%'), { '%': '' });
            await expectStored(visitor, post('a=%E0%A4%A'), { a: '%E0%A4%A' });

            const form = new FormData();
            form.set('a', '1');
            form.set('b[c][d]', '2');
            form.append('e[]', 'Zoë ☂');
            form.append('e[]', '4');
            await expectStored(visitor, { form }, { a: '1', b: { c: { d: '2' } }, e: ['Zoë ☂', '4'] });
        });

        test('a form with a file', async () => {
            const visitor = await servers.open();
            const picture = new Blob([fs.readFileSync(path.join(GOLDEN, 'User Avatars', 'persona-ivy.png'))]);

            // Upload routes share the field named avatar and keep a name in any script.
            const background = new FormData();
            background.set('avatar', picture, 'Zoë ☂.png');
            const uploaded = await visitor.same({ path: '/api/backgrounds/upload', form: background }, 200);
            expect(uploaded.text).toBe('Zoë ☂.png');
            await visitor.same({ path: '/backgrounds/Zo%C3%AB%20%E2%98%82.png' }, 200);

            // The other fields of the form come with it.
            const persona = new FormData();
            persona.set('overwrite_name', 'persona-new.png');
            persona.set('avatar', picture, 'a.png');
            await visitor.same({ path: '/api/avatars/upload', form: persona }, 200);
            await visitor.same({ path: '/User%20Avatars/persona-new.png' }, 200);

            const unexpected = new FormData();
            unexpected.set('file', picture, 'a.png');
            await visitor.same({ path: refuse, form: unexpected }, 400);

            const twice = new FormData();
            twice.append('avatar', picture, 'a.png');
            twice.append('avatar', picture, 'b.png');
            await visitor.same({ path: refuse, form: twice }, 400);

            const deep = new FormData();
            deep.set('a' + '[b]'.repeat(11), '1');
            await visitor.same({ path: refuse, form: deep }, 500);

            await visitor.same(
                { path: refuse, body: 'not a form', headers: { 'content-type': 'multipart/form-data; boundary=x' } },
                500,
            );
            await visitor.same({ path: refuse, body: 'x', headers: { 'content-type': 'multipart/form-data' } }, 500);
        });
    });

    describe('paths and methods', () => {
        test.for([
            ['POST', '/API/Settings/GET', 200],
            ['POST', '/api/settings/get/', 200],
            ['POST', '/api/settings/get?x=1&x=2&y[z]=3', 200],
            ['POST', '/api/settings/get/?x=1', 200],
            ['POST', '/api//settings/get', 404],
            ['POST', '//api/settings/get', 404],
            ['POST', '/api/settings/get//', 404],
            ['POST', '/api/settings/get/extra', 404],
            // A letter written as an escape is not the letter.
            ['POST', '/api/settings/g%65t', 404],
            ['POST', '/api/settings%2Fget', 404],
            ['POST', '/api/settings/get%20', 404],
            ['POST', '/api/settings/get;x=1', 404],
            ['POST', '/api/settings', 404],
            ['POST', '/api/', 404],
            ['POST', '/api/no-such-router/x', 404],
            ['POST', '/api/users/no-such-route', 404],
            ['GET', '/api/users//me', 200],
            ['GET', '/api/users///me', 404],
            ['GET', '/api/settings/get', 404],
            ['HEAD', '/api/settings/get', 404],
            ['PUT', '/api/settings/get', 404],
            ['PATCH', '/api/settings/get', 404],
            ['DELETE', '/api/settings/get', 404],
            ['OPTIONS', '/api/settings/get', 204],
            ['OPTIONS', '/', 204],
            ['OPTIONS', '*', 204],
            ['OPTIONS', '/no-such-file', 204],
            ['POST', '/', 404],
            ['POST', '/index.html', 404],
            ['POST', '/version', 404],
            ['POST', '/csrf-token', 404],
            ['POST', '/callback/%GG', 400],
            ['POST', '/thumbnail', 404],
            ['POST', '/api/themes/save', 200],
            ['POST', '/API/Themes/SAVE', 200],
            ['POST', '/api/themes/save/', 200],
            ['POST', '/api/themes/save?x=1&x=2&y[z]=3', 200],
            ['POST', '/api/themes/save/?x=1', 200],
            ['POST', '/api/themes/save?x=%', 200],
            ['POST', '/api//themes/save', 404],
            ['POST', '/api/themes//save', 200],
            ['POST', '/api/themes/save//', 404],
            ['POST', '/api/themes/save/extra', 404],
            ['POST', '/api/themes/s%61ve', 404],
            ['POST', '/api/themes%2Fsave', 404],
            ['POST', '/api/themes/save%20', 404],
            ['POST', '/api/themes/save%', 404],
            ['POST', '/api/themes/save;x=1', 404],
            ['POST', '/api/themes/x/../save', 404],
            ['POST', '/api/themes/./save', 404],
            ['POST', '/api/themes/x/%2e%2e/save', 400],
            ['POST', '/api/themes/save\\', 400],
            ['POST', '/api/themes/save#x', 200],
            ['POST', '/api/themes', 404],
            ['POST', '/api/themes/', 404],
            ['GET', '/api/themes/save', 404],
            ['HEAD', '/api/themes/save', 404],
            ['PUT', '/api/themes/save', 404],
            ['PATCH', '/api/themes/save', 404],
            ['DELETE', '/api/themes/save', 404],
            ['OPTIONS', '/api/themes/save', 204],
            ['TRACE', '/api/themes/save', 404],
            ['PROPFIND', '/api/themes/save', 404],
        ])('%s %s', async ([method, target, status]) => {
            const visitor = await servers.open();
            const json = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(String(method)) ? { name: 'x' } : undefined;
            await visitor.same({ method: String(method), path: String(target), json }, Number(status));
        });

        test.for(['localhost', 'LOCALHOST:8000', '[::1]:8000', 'localhost:80'])(
            'a request for the host "%s", to a route that Hono answers',
            async (host) => {
                const visitor = await servers.open();
                await visitor.same({ path: '/api/themes/save', json: { name: 'x' }, headers: { host } }, 200);
            },
        );

        // The check of the health of some load balancers. `node:http` always names a host, so it is written by hand.
        test.for([
            'GET /api/extensions/discover HTTP/1.0\r\n\r\n',
            'GET /api/extensions/discover HTTP/1.1\r\nHost:\r\nConnection: close\r\n\r\n',
        ])('a request that names no host, to a route that Hono answers: %j', async (request) => {
            const { reference, candidate } = servers.pair;
            expect(await firstLineOf(candidate.url, request)).toBe('HTTP/1.1 200 OK');
            expect(await firstLineOf(reference.url, request)).toBe('HTTP/1.1 200 OK');
        });

        test('an unknown route is answered once, even when the next request fails', async () => {
            const visitor = await servers.open();
            await visitor.same({ path: '/api/themes/no-such-route', json: {} }, 404);
            await visitor.same({ path: '/api/backups/chat/download', json: { name: 'no backup' } }, 400);
            for (const side of [servers.pair.reference, servers.pair.candidate]) {
                await expect.poll(() => side.server.readOutput()).toContain('non-chat backup file: no backup');
                expect(side.server.readOutput()).not.toContain('ERR_HTTP_HEADERS_SENT');
            }
        });

        // An accepted difference: `@hono/node-server` refuses the request, where Express answered it.
        test.for(['not a host', 'a/b', 'é.example'])(
            'a request for the host "%s", which is no host, to a route that Hono answers',
            async (host) => {
                const visitor = await servers.open();
                await visitor.same({ path: '/api/extensions/discover', headers: { host } }, 400);
                await visitor.same({ path: '/', headers: { host } }, 400);
            },
        );

        test('a request from another site', async () => {
            const visitor = await servers.open();
            for (const origin of ['null', 'http://other.example', 'http://127.0.0.1:8000']) {
                await visitor.same(oldPage('/', { origin }), 200);
                await visitor.same({ path: '/api/settings/get', json: {}, headers: { origin } }, 200);
                const preflight = {
                    origin,
                    'access-control-request-method': 'POST',
                    'access-control-request-headers': 'content-type, x-csrf-token',
                };
                await visitor.same({ method: 'OPTIONS', path: '/api/settings/get', headers: preflight }, 204);
            }
        });
    });

    describe("the user's files", () => {
        beforeAll(() => {
            servers.pair.eachSide((side) => {
                const picture = path.join(side.userDirectory, 'characters', 'Mira.png');
                fs.copyFileSync(picture, path.join(side.userDirectory, 'characters', '100%.png'));
                fs.copyFileSync(picture, path.join(side.userDirectory, 'characters', 'a#b.png'));
                fs.copyFileSync(picture, path.join(side.userDirectory, 'characters', 'a%20b.png'));
                fs.mkdirSync(path.join(side.userDirectory, 'user', 'files', 'sub'), { recursive: true });
                fs.writeFileSync(path.join(side.userDirectory, 'user', 'files', 'note.txt'), 'A note.');
                fs.writeFileSync(path.join(side.userDirectory, 'user', 'files', 'sub', 'note.txt'), 'Another.');
            });
        });

        test.for([
            ['GET', '/characters/Mira.png', 200],
            ['HEAD', '/characters/Mira.png', 200],
            ['GET', '/characters/Mira.png?t=123', 200],
            ['GET', '/characters/Old%20Tom.png', 200],
            ['GET', '/characters/Old Tom.png'.replace(' ', '+'), 404],
            ['GET', '/characters/Zo%C3%AB.png', 200],
            ['GET', '/characters/mira.png', 404],
            ['GET', '/Characters/Mira.png', 200],
            ['GET', '/characters/Mira', 404],
            ['GET', '/characters/Mira/', 404],
            ['GET', '/characters/', 500],
            ['GET', '/characters', 404],
            ['GET', '/characters/no-such.png', 404],
            ['GET', '/characters/Old%2520Tom.png', 404],
            ['GET', '/characters/a%23b.png', 200],
            ['GET', '/characters/%', 400, 'params (invalid encoding)'],
            ['GET', '/characters/..%2Fsettings.json', 403],
            ['GET', '/characters/%2e%2e/settings.json', 400],
            ['GET', '/characters/../settings.json', 403],
            ['GET', '/characters/..%5Csettings.json', 404],
            ['GET', '/characters/%2e%2e%2f%2e%2e%2fconfig.yaml', 403],
            ['GET', '/characters/a%00.png', 404],
            ['GET', '/User%20Avatars/persona-ivy.png', 200],
            ['GET', '/User Avatars/persona-ivy.png'.replace(' ', '%2520'), 404],
            ['GET', '/user%20avatars/persona-ivy.png', 200],
            ['GET', '/user/images/Mira%2Fsketch.png', 200],
            ['GET', '/user/images/no-such.png', 404],
            ['GET', '/user/files/note.txt', 200],
            ['GET', '/user/files/sub/note.txt', 200],
            ['GET', '/user/files/sub//note.txt', 200],
            ['GET', '/user//files/sub/note.txt', 404],
            ['GET', '/user%2Ffiles/sub/note.txt', 404],
            ['GET', '/user/files/sub', 404],
            ['GET', '/backgrounds/no-such.jpg', 404],
            ['GET', '/assets/no-such.mp3', 404],
            ['POST', '/characters/Mira.png', 200],
            ['PUT', '/characters/Mira.png', 200],
            ['DELETE', '/characters/Mira.png', 200],
        ])('%s %s', async ([method, target, status, issue]) => {
            const visitor = await servers.open();
            await visitor.same(
                { method: String(method), path: String(target), schemaIssue: issue ? String(issue) : undefined },
                Number(status),
            );
        });

        test('a file with % in its name is the file that is sent', async () => {
            const visitor = await servers.open();
            const picture = await visitor.same({ path: '/characters/Mira.png' }, 200);
            for (const name of ['100%25.png', 'a%2520b.png']) {
                const answer = await visitor.same({ path: `/characters/${name}` }, 200);
                expect(answer.body).toEqual(picture.body);
            }
        });

        test('only images opt out of caching in Firefox', async () => {
            const visitor = await servers.open();
            const headers = { 'user-agent': 'Mozilla/5.0 Firefox/140.0' };
            const image = await visitor.same({ path: '/characters/Mira.png', headers }, 200);
            const note = await visitor.same({ path: '/user/files/note.txt', headers }, 200);
            expect(image.headers['cache-control']).toEqual(['must-understand, no-store']);
            expect(note.headers['cache-control']).toEqual(['public, max-age=0']);
        });

        test('a part of a file, and a file the browser has', async () => {
            const visitor = await servers.open();
            await visitor.same({ path: '/characters/Mira.png', headers: { range: 'bytes=0-15' } }, 206);
            const first = await visitor.send({ path: '/characters/Mira.png' });
            const etag = (name: 'reference' | 'candidate') => responseHeader(first[name].exchange, 'ETag');
            await visitor.same(
                (side) => ({ path: '/characters/Mira.png', headers: { 'if-none-match': etag(side.name) } }),
                304,
            );
        });
    });
});

describe('CORS with two origins allowed', () => {
    const servers = usePair({ config: { cors: { origin: ['https://a.example', 'https://b.example'] } } });

    test('the libraries of the browser code are answered for each origin, and say that they depend on it', async () => {
        for (const origin of ['https://a.example', 'https://b.example']) {
            const answer = await servers
                .visitor()
                .same({ path: '/lib.js', headers: { origin, 'accept-encoding': 'gzip' } }, 200);
            expect(answer.headers['access-control-allow-origin']).toEqual([origin]);
            expect(answer.headers.vary).toEqual(['Origin, Accept-Encoding']);
        }
    });
});
