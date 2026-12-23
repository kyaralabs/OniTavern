import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';

import { read as readCard } from '../../../src/character-card-parser.ts';
import { GOLDEN } from '../util/fixtures.ts';
import { provider } from '../util/outbound.ts';
import { usePair } from '../util/pair.ts';

describe('importing characters and lorebooks', () => {
    const servers = usePair({ config: { whitelistImportDomains: ['cards.example'] } });
    // These are the spellings used by importFromExternalUrl in the browser.
    const byUrl = '/api/content/importURL';
    const byId = '/api/content/importUUID';
    const uuid = '7adb0ed8-d818-55c8-20b3-506980fb40f0';
    const png = fs.readFileSync(path.join(GOLDEN, 'characters/Mira.png'));

    test('a Chub character carries the card in the PNG and the URL route escapes the attachment name', async () => {
        const visitor = await servers.open();
        const definition = { name: 'Zoë Sky', first_message: 'Hello ☂' };
        servers.pair.answerOutbound(
            provider({
                'GET /api/characters/artist/sky': [
                    200,
                    { node: { definition, max_res_url: 'https://art.example/sky.png' } },
                ],
                'GET /sky.png': (_, response) => void response.end(png),
            }),
        );
        for (const [route, url, filename] of [
            [byUrl, 'https://chub.ai/characters/artist/sky', 'Zo%C3%AB%20Sky.png'],
            [byId, 'artist/sky', 'Zoë Sky.png'],
        ]) {
            const card = await visitor.same({ path: route, json: { url } }, 200);
            expect(card.headers['content-type']).toEqual(['image/png']);
            expect(card.headers['x-custom-content-type']).toEqual(['character']);
            expect(card.headers['content-disposition']).toEqual([`attachment; filename="${filename}"`]);
            expect(JSON.parse(readCard(card.raw.body)).data).toMatchObject({
                name: 'Zoë Sky',
                creator: 'artist',
                first_mes: 'Hello ☂',
            });
            expect(await servers.pair.sameOutbound()).toMatchObject([
                { url: 'https://api.chub.ai/api/characters/artist/sky?full=true' },
                { url: 'https://art.example/sky.png' },
            ]);
        }
    });

    test('both routes return a Chub lorebook as the original JSON file', async () => {
        const visitor = await servers.open();
        const raw = '{ "entries": {} }\n';
        servers.pair.answerOutbound(
            provider({
                'GET /api/lorebooks/artist/sea': [200, { node: { id: 42 } }],
                'GET /api/v4/projects/42/repository/files/raw%252Fsillytavern_raw.json/raw': (_, response) => {
                    response.writeHead(200, { 'content-type': 'application/json' });
                    response.end(raw);
                },
            }),
        );
        for (const [route, url] of [
            [byUrl, 'https://characterhub.org/lorebooks/artist/sea'],
            [byId, 'lorebooks/artist/sea'],
        ]) {
            const book = await visitor.same({ path: route, json: { url } }, 200);
            expect(book.headers['content-type']).toEqual(['application/json; charset=utf-8']);
            expect(book.headers['content-disposition']).toEqual(['attachment; filename="sea.json"']);
            expect(book.headers['x-custom-content-type']).toEqual(['lorebook']);
            expect(book.raw.body.toString()).toBe(raw);
        }
    });

    test('an ID import uses UTF-8 only when the name cannot fit in a quoted filename', async () => {
        const visitor = await servers.open();
        const book = { entries: {} };
        servers.pair.answerOutbound(
            provider({
                'GET /api/lorebooks/artist/sea%23': [200, { node: { id: 42 } }],
                "GET /api/lorebooks/artist/%E6%B5%B7's%20(2)%20%23": [200, { node: { id: 42 } }],
                'GET /api/v4/projects/42/repository/files/raw%252Fsillytavern_raw.json/raw': [200, book],
            }),
        );
        const plain = await visitor.same({ path: byId, json: { url: 'lorebooks/artist/sea%23' } }, 200);
        expect(plain.headers['content-disposition']).toEqual(['attachment; filename="sea%23.json"']);

        const { reference, candidate } = await visitor.send({
            path: byId,
            json: { url: "lorebooks/artist/海's (2) %23" },
        });
        expect(reference.description.status).toBe(500);
        expect(candidate.description.status).toBe(200);
        if (!candidate.description.headers) throw new Error('Missing lorebook response headers');
        expect(candidate.description.headers['content-disposition']).toEqual([
            "attachment; filename*=UTF-8''%E6%B5%B7%27s%20%282%29%20%2523.json",
        ]);
        expect(candidate.description.headers['x-custom-content-type']).toEqual(['lorebook']);
        expect(candidate.exchange.body).toEqual(plain.raw.body);
    });

    test('a Pygmalion character without an avatar falls back to JSON', async () => {
        const visitor = await servers.open();
        const data = { character: { data: { name: 'Mira' } } };
        servers.pair.answerOutbound(provider({ [`GET /api/export/character/${uuid}/v2`]: [200, data] }));
        const card = await visitor.same({ path: byId + '/', json: { url: uuid } }, 200);
        expect(card.headers['content-disposition']).toEqual([`attachment; filename="${uuid}.json"`]);
        expect(card.headers['x-custom-content-type']).toEqual(['character']);
        expect(card.json).toEqual(data);
    });

    test('a Janitor download with no media type stays binary', async () => {
        const visitor = await servers.open();
        servers.pair.answerOutbound(
            provider({
                'POST /api/v1/download': [200, { status: 'ok', downloadUrl: 'https://art.example/avatar' }],
                'GET /avatar': (_, response) => void response.end(png),
            }),
        );
        const card = await visitor.same({ path: byId, json: { url: uuid + '_character' } }, 200);
        expect(card.headers['content-type']).toEqual(['application/octet-stream']);
        expect(card.raw.body).toEqual(png);
        expect(await servers.pair.sameOutbound()).toMatchObject([
            { method: 'POST', body: { characterId: uuid } },
            { url: 'https://art.example/avatar' },
        ]);
    });

    test('a whitelisted host can return an extensionless PNG or a type with its own charset', async () => {
        const visitor = await servers.open();
        servers.pair.answerOutbound(
            provider({
                'GET /card': (_, response) => void response.end(png),
                'GET /card.json': (_, response) => {
                    response.writeHead(200, { 'content-type': 'text/plain; charset=iso-8859-1' });
                    response.end('original');
                },
            }),
        );
        const card = await visitor.same(
            { path: '/API/CONTENT/IMPORTURL/', json: { url: 'https://cards.example/card?v=3' } },
            200,
        );
        expect(card.headers['content-disposition']).toEqual(['attachment; filename="card.png"']);
        expect(card.raw.body).toEqual(png);
        const text = await visitor.same({ path: byUrl, json: { url: 'https://cards.example/card.json' } }, 200);
        expect(text.headers['content-type']).toEqual(['text/plain; charset=iso-8859-1']);
    });

    test('missing inputs, blocked hosts, and a download that returns no character', async () => {
        const visitor = await servers.open();
        for (const route of [byUrl, byId]) {
            await visitor.same({ path: route, schemaIssue: 'body.url (expected string)', json: {} }, 400);
        }
        await visitor.same({ path: byUrl, json: { url: 'https://other.example/card' } }, 404);
        await visitor.same({ path: byUrl, json: { url: 'https://pygmalion.chat/no-id' } }, 404);
        expect(await servers.pair.sameOutbound()).toEqual([]);

        const slug = 'Mira~6903e991c90fd1dba52c036d917e99c6.gz';
        servers.pair.answerOutbound(provider({ 'GET /file/6903e991c90fd1dba52c036d917e99c6.gz': [404, {}] }));
        await visitor.same({ path: byUrl, json: { url: 'https://perchance.org/ai-character-chat?data=' + slug } }, 404);
        await visitor.same({ path: byId, json: { url: slug } }, 500);
        expect(await servers.pair.sameOutbound()).toHaveLength(2);
    });
});
