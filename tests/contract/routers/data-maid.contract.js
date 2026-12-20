import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, test } from 'vitest';

import { GOLDEN, keepStartupSnapshot } from '../util/fixtures.js';
import { usePair } from '../util/pair.js';

describe('Data Maid', () => {
    const servers = usePair({ userTemplate: GOLDEN, config: { enableUserAccounts: true } });
    const base = '/api/data-maid';
    const loose = 'user/files/notes.unknownext';
    const attached = 'user/files/attached.txt';
    const picture = 'user/images/Mira/loose.png';
    const bytes = fs.readFileSync(path.join(GOLDEN, 'User Avatars/persona-ivy.png'));

    beforeAll(() => {
        servers.pair.eachSide(keepStartupSnapshot);
        servers.pair.eachSide(({ userDirectory }) => {
            fs.writeFileSync(path.join(userDirectory, loose), 'A loose note ☂');
            fs.writeFileSync(path.join(userDirectory, attached), 'Part of a chat');
            const message = { extra: { files: [{ url: attached }] } };
            fs.writeFileSync(path.join(userDirectory, 'chats/Mira/attachment.jsonl'), JSON.stringify(message));
            fs.writeFileSync(path.join(userDirectory, picture), bytes);
            for (const file of [loose, attached, picture]) {
                fs.utimesSync(path.join(userDirectory, file), 1700000000, 1700000000);
            }
        });
    });

    async function login(handle = 'default-user') {
        const visitor = await servers.open();
        await visitor.same({ path: '/api/users/login', json: { handle } }, 200);
        return visitor;
    }

    /** @param {Awaited<ReturnType<typeof login>>} visitor */
    async function scan(visitor) {
        const results = await visitor.send({
            method: 'POST',
            path: base + '/report',
            // File hashes include each server's data directory. Keep the originals for the requests below.
            describeBody: (body) =>
                JSON.parse(body.toString(), (key, value) =>
                    (key === 'token' || key === 'hash') && /^[0-9a-f]{64}$/.test(value) ? '<' + key + '>' : value,
                ),
        });
        visitor.compare(results, 200);
        /** @param {Buffer} body */
        function read(body) {
            const { token, report } = JSON.parse(body.toString());
            const hash = report.files[0]?.hash;
            return { token, report, viewNote: view(token, hash), deleteNote: { token, hashes: [hash] } };
        }
        return { reference: read(results.reference.exchange.body), candidate: read(results.candidate.exchange.body) };
    }

    /** @param {string} token @param {string} hash */
    const view = (token, hash) => base + '/view?hash=' + hash + '&token=' + token;

    test('previewing and deleting a loose picture leaves the other files intact', async () => {
        const visitor = await login();
        const results = await scan(visitor);
        const { report } = results.candidate;
        expect(report.images).toMatchObject([{ name: 'loose.png', parent: 'Mira', size: bytes.length }]);
        expect(report.files).toMatchObject([{ name: 'notes.unknownext' }]);

        /** @param {'reference' | 'candidate'} side */
        const image = (side) => view(results[side].token, results[side].report.images[0].hash);
        const preview = await visitor.same(({ name }) => ({ path: image(name), headers: { range: 'bytes=0-4' } }), 200);
        expect(preview.headers['content-type']).toEqual(['image/png']);
        expect(preview.raw.body).toEqual(bytes);
        const bracketed = await visitor.same(
            ({ name }) => ({ path: image(name).replace('hash=', 'hash[]=').replace('token=', 'token[]=') }),
            200,
        );
        expect(bracketed.raw.body).toEqual(bytes);
        await visitor.same(({ name }) => ({ path: image(name), method: 'HEAD' }), 200);
        const note = await visitor.same(({ name }) => ({ path: results[name].viewNote }), 200);
        expect(note.headers['content-type']).toEqual(['text/plain']);
        expect(note.text).toBe('A loose note ☂');

        /** @param {{ name: 'reference' | 'candidate' }} side */
        const remove = ({ name }) => {
            const { token, report } = results[name];
            const hash = report.images[0].hash;
            return { path: base + '/delete', json: { token, hashes: ['unknown', hash, hash] } };
        };
        await visitor.same(remove, 204);
        // A retry refers to a file that has disappeared since the scan.
        const retry = await visitor.send(remove);
        expect(retry.reference.description.status).toBe(204);
        expect(retry.candidate.description.status).toBe(409);
        await visitor.same(({ name }) => ({ path: image(name) }), 404);
        servers.pair.eachSide(({ userDirectory }) => {
            expect(fs.existsSync(path.join(userDirectory, picture))).toBe(false);
            expect(fs.existsSync(path.join(userDirectory, loose))).toBe(true);
            expect(fs.existsSync(path.join(userDirectory, attached))).toBe(true);
        });
    });

    test('a second scan replaces the first token and closing the dialog retires the second', async () => {
        const visitor = await login();
        const first = await scan(visitor);
        const second = await scan(visitor);
        await visitor.same(({ name }) => ({ path: first[name].viewNote }), 403);
        await visitor.same(({ name }) => ({ path: view(second[name].token, 'unknown') }), 404);
        await visitor.same(
            ({ name }) => ({ path: base + '/delete', json: { token: second[name].token, hashes: [] } }),
            400,
        );
        await visitor.same(({ name }) => ({ path: base + '/finalize', json: { token: second[name].token } }), 204);
        await visitor.same(({ name }) => ({ path: second[name].viewNote }), 403);
        await visitor.same(({ name }) => ({ path: base + '/delete', json: second[name].deleteNote }), 403);
    });

    test('another account cannot use or close the report', async () => {
        const owner = await login();
        await owner.same({ path: '/api/users/create', json: { handle: 'ann', name: 'Ann' } }, 200);
        const ann = await login('ann');
        const results = await scan(owner);
        await ann.same(({ name }) => ({ path: results[name].viewNote }), 403);
        await ann.same(({ name }) => ({ path: view(results[name].token, 'unknown') }), 403);
        await ann.same(({ name }) => ({ path: base + '/delete', json: results[name].deleteNote }), 403);
        await ann.same(({ name }) => ({ path: base + '/finalize', json: { token: results[name].token } }), 403);
        await scan(ann);
        await owner.same(({ name }) => ({ path: results[name].viewNote }), 200);
    });
});
