import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';

import { provider } from '../util/outbound.js';
import { usePair } from '../util/pair.js';

describe('the assets', () => {
    const servers = usePair({ config: { whitelistImportDomains: ['assets.example'] } });
    const download = '/api/assets/download';
    const remove = '/api/assets/delete';
    const url = 'https://assets.example/song';
    const song = { category: 'bgm', filename: 'rain.mp3' };
    const bytes = Buffer.from([0x49, 0x44, 0x33, 0xff, 0, 0x80]);

    /** @param {string[]} files Paths relative to the user directory */
    function seed(files) {
        servers.pair.eachSide(({ userDirectory }) => {
            for (const file of files) {
                const target = path.join(userDirectory, file);
                fs.mkdirSync(path.dirname(target), { recursive: true });
                fs.writeFileSync(target, '{}');
            }
        });
    }

    test('the list creates the categories and gives the browser paths to models, animations and ordinary files', async () => {
        const visitor = await servers.open();
        const list = () => visitor.same({ method: 'POST', path: '/api/assets/get' }, 200);
        servers.pair.eachSide(({ userDirectory }) =>
            fs.rmSync(path.join(userDirectory, 'assets'), { recursive: true, force: true }),
        );
        expect((await list()).json).toEqual({});

        seed([
            'assets/blip',
            'assets/bgm/.placeholder',
            'assets/bgm/song.mp3',
            'assets/extra/tone.wav',
            'assets/temp/partial',
            'assets/live2d/Mira/mira.model3.json',
            'assets/live2d/Mira/physics.json',
            'assets/vrm/model/Mira/mira.vrm',
            'assets/vrm/animation/wave.vrma',
            'assets/vrm/animation/empty.placeholder',
        ]);
        expect((await list()).json).toEqual({
            bgm: ['assets/bgm/song.mp3'],
            ambient: [],
            blip: [],
            character: [],
            extra: ['assets/extra/tone.wav'],
            live2d: ['/assets/live2d/Mira/mira.model3.json'],
            vrm: { model: ['/assets/vrm/model/Mira/mira.vrm'], animation: ['/assets/vrm/animation/wave.vrma'] },
        });
        expect(fs.statSync(path.join(servers.pair.candidate.userDirectory, 'assets/blip')).isDirectory()).toBe(true);
    });

    test('a download replaces both an unfinished download and a previous copy, then the file can be deleted', async () => {
        const visitor = await servers.open();
        seed(['assets/temp/rain.mp3', 'assets/bgm/rain.mp3']);
        servers.pair.answerOutbound(provider({ 'GET /song': (_, response) => void response.end(bytes) }));
        const saved = await visitor.same({ path: download, json: { ...song, category: ['bgm'], url } }, 200);
        expect(saved.text).toBe('OK');
        expect(await servers.pair.sameOutbound()).toMatchObject([{ method: 'GET', url }]);
        await servers.pair.sameData();
        const read = await visitor.same({ path: '/assets/bgm/rain.mp3' }, 200);
        expect(read.raw.body).toEqual(bytes);
        expect(fs.existsSync(path.join(servers.pair.candidate.userDirectory, 'assets/temp/rain.mp3'))).toBe(false);

        expect((await visitor.same({ path: remove, json: song }, 200)).text).toBe('OK');
        await visitor.same({ path: '/assets/bgm/rain.mp3' }, 404);
        await visitor.same({ path: remove, json: song }, 400);
    });

    test('a character goes back to the browser with the type of its filename and leaves no copy', async () => {
        const visitor = await servers.open();
        servers.pair.answerOutbound(
            provider({
                'GET /card': (_, response) => {
                    response.writeHead(200, { 'content-type': 'text/plain' });
                    response.end(bytes);
                },
            }),
        );
        for (const [filename, type] of [
            ['Mira.png', 'image/png'],
            ['Mira.charx', 'application/octet-stream'],
        ]) {
            const json = { url: 'https://assets.example/card', category: 'character', filename };
            const card = await visitor.same({ path: download, json }, 200);
            expect(card.headers['content-type']).toEqual([type]);
            expect(card.raw.body).toEqual(bytes);
            // The reference sends the card just before unlinkSync. It must finish removing the file
            // before it can serve the next request, so the data folders can then be compared safely.
            for (const folder of ['temp', 'character']) {
                await visitor.same({ path: `/assets/${folder}/${filename}` }, 404);
            }
        }
    });

    test('invalid downloads and deletions are refused before contacting the host', async () => {
        const visitor = await servers.open();
        await visitor.same({ path: download, json: { ...song, url: 'bad URL' } }, 400);
        await visitor.same(
            {
                schemaIssue: 'body.category (invalid type), body.filename (expected string)',
                path: download,
                json: { url: 'https://other.example/song' },
            },
            404,
        );
        for (const route of [download, remove]) {
            const send = (/** @type {object} */ fields, /** @type {string | undefined} */ issue) =>
                visitor.same(
                    {
                        path: route,
                        schemaIssue: issue,
                        json: { ...song, url, ...fields },
                    },
                    400,
                );
            await send({ category: 'other' }, 'body.category (invalid type)');
            const forbidden = await send({ filename: 'bad.EXE' }, undefined);
            expect(forbidden.text).toBe('Forbidden file extension.');
            expect(forbidden.headers['content-type']).toEqual(['text/html; charset=utf-8']);
            await send({ filename: '../song.mp3' }, undefined);
        }
        expect(await servers.pair.sameOutbound()).toEqual([]);
        servers.pair.answerOutbound(provider({ 'GET /song': [503, {}] }));
        await visitor.same({ path: download, json: { ...song, url } }, 500);
        expect(await servers.pair.sameOutbound()).toHaveLength(1);
    });

    test('a character has its own sounds and one level of Live2D model folders', async () => {
        const visitor = await servers.open();
        seed([
            'characters/Mira/bgm/.placeholder',
            'characters/Mira/bgm/song.mp3',
            'characters/Mira/live2d/model.json',
            'characters/Mira/live2d/set/model.json',
            'characters/Mira/live2d/set/physics.json',
            'characters/Mira/live2d/set/nested/model.json',
        ]);
        /** @type {(query: string, status?: number, issue?: string) => Promise<import('../util/pair.js').Answer>} */
        const list = (query, status = 200, issue) =>
            visitor.same(
                {
                    method: 'POST',
                    schemaIssue: issue,
                    path: '/api/assets/character?' + query,
                },
                status,
            );
        await list('category=bgm', 400, 'query.name (expected string)');
        await list('name=Mira&category=other', 400, 'query.category (invalid type)');
        expect((await list('name=Absent&category=bgm')).json).toEqual([]);
        expect((await list('name=Mira%3F&category=bgm')).json).toEqual(['/characters/Mira/bgm/song.mp3']);
        expect((await list('name=Mira&category=live2d')).json).toEqual([
            path.join('characters', 'Mira', 'live2d', 'set', 'model.json'),
        ]);
    });
});
