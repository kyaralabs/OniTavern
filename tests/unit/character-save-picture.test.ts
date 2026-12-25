/**
 * Starts the real server on a copy of the golden user data folder and checks what a save of a card, an upload and
 * an import do to the picture of a character.
 *
 * The rule: a picture is encoded again, which keeps its pixels and drops what else the file holds, unless it is
 * animated or the image library refuses it. Then the file is kept whole, and only the card in it is replaced.
 * A picture that is already in the form the server writes is not encoded again (`Wren.png`, in the golden data
 * test).
 *
 * SillyTavern kept more files whole: its image library refused a PNG for many flaws in a chunk before the picture
 * data, such as a text of more than a megabyte. The library used here reads those, so they are encoded like any
 * other picture. What must hold for them is that a save loses no pixel and nothing of the card.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { ZipArchive } from 'archiver';
import extract from 'png-chunks-extract';
import PNGtext from 'png-chunk-text';
import sharp from 'sharp';

import { read } from '../../src/character-card-parser.ts';
import encode, { type Chunk } from '../../src/png/encode.ts';
import { ApiClient, createDataRoot, REPO_ROOT, startServer } from '../util/test-server.ts';

const TEMPLATE = path.join(REPO_ROOT, 'tests', 'fixtures', 'golden-data', 'default-user');

type ArchiveEntries = Record<string, Buffer | Record<string, unknown>>;

const isCard = (chunk: Chunk): boolean =>
    chunk.name === 'tEXt' &&
    ['chara', 'ccv3'].includes(Buffer.from(chunk.data).toString('latin1').split('\0')[0].toLowerCase());

/** Read the PNG chunks of a card from the golden data. */
const readTemplate = (name: string): Chunk[] =>
    extract(new Uint8Array(fs.readFileSync(path.join(TEMPLATE, 'characters', name))));

/** Every chunk of the file but the card, with its bytes */
const readAllButCard = (file: Buffer): string[] =>
    extract(new Uint8Array(file))
        .filter((chunk) => !isCard(chunk))
        .map((chunk) => `${chunk.name} ${Buffer.from(chunk.data).toString('hex')}`);

/** The names of its chunks, a run of the same name counted once */
const readNames = (file: Buffer): string[] =>
    extract(new Uint8Array(file))
        .map((chunk) => chunk.name)
        .filter((name, index, names) => name !== names[index - 1]);

/** Image dimensions and RGBA pixels. */
async function decode(file: Buffer) {
    const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    return { width: info.width, height: info.height, pixels: data };
}

/** Where the first chunk of that name is */
const indexOf = (chunks: Chunk[], name: string): number => chunks.findIndex((chunk) => chunk.name === name);

/** Store each buffer as-is and encode the remaining files as JSON. */
function zip(entries: ArchiveEntries): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const archive = new ZipArchive();
        const parts: Buffer[] = [];
        archive.on('data', (part) => parts.push(part));
        archive.on('error', reject);
        archive.on('end', () => resolve(Buffer.concat(parts)));
        for (const [name, entry] of Object.entries(entries)) {
            archive.append(Buffer.isBuffer(entry) ? entry : JSON.stringify(entry), { name });
        }
        archive.finalize();
    });
}

describe('the stored picture of a saved card', () => {
    let dataRoot: string;
    let charactersDir: string;
    let server: Awaited<ReturnType<typeof startServer>>;
    let api: ApiClient;

    beforeAll(async () => {
        dataRoot = createDataRoot({ userTemplate: TEMPLATE });
        charactersDir = path.join(dataRoot, 'default-user', 'characters');
        server = await startServer({ dataRoot });
        api = await new ApiClient(server.url).init();
    }, 60_000);

    afterAll(async () => {
        await server?.stop();
        if (dataRoot) {
            fs.rmSync(dataRoot, { recursive: true, force: true });
        }
    });

    test.each([
        ['A.pngB.png', 'AB.png.png'],
        ['Tall.PNG', 'Tall.PNG.png'],
    ])('merging changes into %s leaves %s intact', async (avatar, neighbor) => {
        const selected = path.join(charactersDir, avatar);
        const other = path.join(charactersDir, neighbor);
        fs.copyFileSync(path.join(charactersDir, 'Mira.png'), selected);
        const original = fs.readFileSync(path.join(charactersDir, 'Bram.png'));
        fs.writeFileSync(other, original);

        const result = await api.postJson<{ updated: string[] }>('/api/characters/merge-attributes', {
            avatars: [avatar],
            data: { creator: 'Updated' },
        });
        expect(result.updated).toEqual([avatar]);
        expect(fs.readFileSync(other).equals(original)).toBe(true);
        expect(JSON.parse(read(fs.readFileSync(selected)))).toMatchObject({ creator: 'Updated' });
    });

    const save = async (fileName: string) => {
        // Bulk mode keeps the file name out of the card itself.
        const avatars = [`${fileName}.png`];
        const result = await api.postJson<{ updated: string[] }>('/api/characters/merge-attributes', {
            avatars,
            data: {},
        });
        expect(result.updated).toEqual(avatars);
    };

    // Each is Wren's picture with one more thing, for which SillyTavern kept the file whole. The image library
    // reads them all.
    test.each([
        [
            'an international text chunk that is cut short',
            'CutShort',
            (chunks: Chunk[]) => chunks.splice(1, 0, { name: 'iTXt', data: Buffer.from('no separator here') }),
        ],
        [
            'a text chunk whose keyword is too long',
            'LongKeyword',
            (chunks: Chunk[]) =>
                chunks.splice(1, 0, { name: 'tEXt', data: Buffer.from(`${'k'.repeat(80)}\0value`, 'latin1') }),
        ],
        [
            'a compressed text chunk that does not decompress',
            'BadText',
            (chunks: Chunk[]) =>
                chunks.splice(1, 0, { name: 'zTXt', data: Buffer.from('Comment\0\0not compressed', 'latin1') }),
        ],
        [
            'two gamma chunks',
            'TwoGammas',
            (chunks: Chunk[]) => {
                const gamma = { name: 'gAMA', data: Buffer.from([0, 0, 0xb1, 0x8f]) };
                chunks.splice(1, 0, gamma, gamma);
            },
        ],
        [
            'a transparent colour, which a picture with a transparency channel may not have',
            'Transparent',
            (chunks: Chunk[]) => chunks.splice(1, 0, { name: 'tRNS', data: Buffer.alloc(6) }),
        ],
        [
            'more than a megabyte of text before the picture data',
            'LongText',
            (chunks: Chunk[]) =>
                chunks.splice(indexOf(chunks, 'IDAT'), 0, PNGtext.encode('workflow', 'w'.repeat(1.5 * 1024 * 1024))),
        ],
        [
            'a card of more than a megabyte before the picture data',
            'LongCard',
            (chunks: Chunk[]) => {
                const cards = chunks.filter(isCard).map((chunk) => {
                    const { keyword, text } = PNGtext.decode(chunk.data);
                    const card = JSON.parse(Buffer.from(text, 'base64').toString('utf8'));
                    card.data.description = 'd'.repeat(1.5 * 1024 * 1024);
                    return PNGtext.encode(keyword, Buffer.from(JSON.stringify(card), 'utf8').toString('base64'));
                });
                const others = chunks.filter((chunk) => !isCard(chunk));
                chunks.splice(0, chunks.length, ...others);
                chunks.splice(indexOf(chunks, 'IDAT'), 0, ...cards);
            },
        ],
    ])('a save of a picture with %s keeps its pixels and its card', async (_what, name, change) => {
        const chunks = readTemplate('Wren.png');
        change(chunks);
        const cardPath = path.join(charactersDir, `${name}.png`);
        const before = Buffer.from(encode(chunks));
        fs.writeFileSync(cardPath, before);

        await save(name);

        const after = fs.readFileSync(cardPath);
        expect(await decode(after)).toEqual(await decode(before));
        expect(JSON.parse(read(after))).toEqual(JSON.parse(read(before)));
        // The picture was encoded again: the file is now in the form the server writes.
        expect(readNames(after)).toEqual(['IHDR', 'pHYs', 'IDAT', 'tEXt', 'IEND']);
    });

    test.each([
        [
            'a wrong checksum at the end of its picture data',
            'WrongChecksum',
            (chunks: Chunk[]) => chunks.findLast((chunk) => chunk.name === 'IDAT')?.data.fill(0, -4),
        ],
        [
            'a chunk that the library does not know and may not skip',
            'Unknown',
            (chunks: Chunk[]) => chunks.splice(1, 0, { name: 'ABCD', data: Buffer.from('data') }),
        ],
    ])('a save keeps a picture with %s as it is, because the image library refuses it', async (_what, name, change) => {
        // A gamma keeps the picture out of the form the server writes, which is never encoded again.
        const chunks = readTemplate('Wren.png');
        chunks.splice(1, 0, { name: 'gAMA', data: Buffer.from([0, 0, 0xb1, 0x8f]) });
        change(chunks);
        const cardPath = path.join(charactersDir, `${name}.png`);
        const before = Buffer.from(encode(chunks));
        fs.writeFileSync(cardPath, before);
        await expect(sharp(before, { failOn: 'truncated' }).raw().toBuffer()).rejects.toThrow();

        await save(name);

        const after = fs.readFileSync(cardPath);
        expect(readAllButCard(after)).toEqual(readAllButCard(before));
        expect(JSON.parse(read(after))).toEqual(JSON.parse(read(before)));
    });

    test('a save fails, and leaves the file, when the kept file has a card with a zero byte in its text', async () => {
        // One pixel in a row whose filter does not exist, which the image library refuses. A text with a zero
        // byte is not valid: the image library drops it from a picture that it reads, and a save cannot replace
        // it in a file that is kept whole.
        const cardPath = path.join(charactersDir, 'Odd.png');
        const file = Buffer.from(
            encode([
                { name: 'IHDR', data: Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]) },
                { name: 'IDAT', data: zlib.deflateSync(Buffer.from([5, 10, 20, 30, 255])) },
                { name: 'tEXt', data: Buffer.from('chara\0one\0two') },
                { name: 'IEND', data: Buffer.alloc(0) },
            ]),
        );
        fs.writeFileSync(cardPath, file);

        const response = await api.post('/api/characters/edit', { ch_name: 'Odd', avatar_url: 'Odd.png' });

        expect(response.status).toBe(500);
        expect(fs.readFileSync(cardPath)).toEqual(file);
    });

    test('a JSON save keeps a boolean favorite and zero talkativeness in both card formats', async () => {
        const fields = { fav: true, talkativeness: 0 };
        const response = await api.post('/api/characters/create', { ch_name: 'Quiet', ...fields });
        expect(response.status).toBe(200);
        const card = JSON.parse(read(fs.readFileSync(path.join(charactersDir, await response.text()))));
        expect(card).toMatchObject({ ...fields, data: { extensions: fields } });
    });

    test('an incomplete V2 replacement leaves the whole saved card intact', async () => {
        const file = path.join(charactersDir, 'Replacing.png');
        const original = fs.readFileSync(path.join(charactersDir, 'Mira.png'));
        fs.writeFileSync(file, original);
        const form = new FormData();
        form.set('preserved_name', 'Replacing.png');
        form.set('if_unchanged', String(fs.statSync(file).ctimeMs));
        form.set('file_type', 'json');
        form.set('avatar', new Blob(['{"spec":"chara_card_v2","data":{"name":"Incomplete"}}']), 'card.json');

        const result = await api.postJson('/api/characters/import', form);
        expect(fs.readFileSync(file).equals(original)).toBe(true);
        expect(result).toEqual({ error: true });
    });

    test('a second editor cannot overwrite, delete or recreate a changed card', async () => {
        const avatar_url = 'Editing.png';
        const file = path.join(charactersDir, avatar_url);
        fs.copyFileSync(path.join(charactersDir, 'Mira.png'), file);
        const revision = async () =>
            String((await api.postJson<{ date_added: number }>('/api/characters/get', { avatar_url })).date_added);
        const draft = { avatar_url, ch_name: 'Mira', if_unchanged: await revision() };
        const form = new FormData();
        for (const [key, value] of Object.entries(draft)) form.set(key, value);
        form.set('avatar', new Blob([fs.readFileSync(path.join(charactersDir, 'Wren.png'))]), 'new.png');
        form.set('tags[]', 'sea, salt');
        form.set('alternate_greetings', '');
        expect((await api.post('/api/characters/edit', form)).status).toBe(200);
        const saved = fs.readFileSync(file);
        expect(JSON.parse(read(saved))).toMatchObject({
            tags: ['sea, salt'],
            data: { alternate_greetings: [], tags: ['sea, salt'], character_book: { name: 'Mira notes' } },
        });
        expect((await api.post('/api/characters/edit', { ...draft, description: 'Old draft' })).status).toBe(409);
        expect((await api.post('/api/characters/delete', draft)).status).toBe(409);
        expect(fs.readFileSync(file).equals(saved)).toBe(true);

        const current = { ...draft, if_unchanged: await revision() };
        expect((await api.post('/api/characters/delete', current)).status).toBe(200);
        expect((await api.post('/api/characters/edit', current)).status).toBe(409);
        expect(fs.existsSync(file)).toBe(false);
    });

    test('a save gives the default picture to a character whose stored picture is missing', async () => {
        const response = await api.post('/api/characters/edit', { ch_name: 'Ghost', avatar_url: 'Ghost.png' });

        expect(response.status).toBe(200);
        expect((await api.postJson<{ name: string }>('/api/characters/get', { avatar_url: 'Ghost.png' })).name).toBe(
            'Ghost',
        );
        const defaultPicture = await decode(fs.readFileSync(path.join(REPO_ROOT, 'static', 'img', 'ai4.png')));
        expect(await decode(fs.readFileSync(path.join(charactersDir, 'Ghost.png')))).toEqual(defaultPicture);
    });

    test('a save that encodes the stored picture does not undo an upload that comes meanwhile', async () => {
        // A stored picture that is not in the form the server writes, and so large that its encoding is under way
        // when the upload comes.
        const large = sharp({ create: { width: 8000, height: 6000, channels: 3, background: '#c04040' } });
        const chunks = extract(new Uint8Array(await large.png({ palette: true }).toBuffer()));
        chunks.splice(-1, 0, ...readTemplate('Wren.png').filter(isCard));
        const cardPath = path.join(charactersDir, 'Large.png');
        fs.writeFileSync(cardPath, Buffer.from(encode(chunks)));
        const small = sharp({ create: { width: 40, height: 60, channels: 3, background: '#4080c0' } });
        const form = new FormData();
        form.append('avatar_url', 'Large.png');
        form.append('avatar', new Blob([new Uint8Array(await small.png().toBuffer())]), 'small.png');

        const saving = save('Large');
        await new Promise((resolve) => setTimeout(resolve, 20));
        const upload = await api.post('/api/characters/edit-avatar', form);

        await saving;
        expect(upload.status).toBe(200);
        expect(await sharp(fs.readFileSync(cardPath)).metadata()).toMatchObject({ width: 40, height: 60 });
    });

    test('a change of one field of a card is not lost to a save that encodes its picture meanwhile', async () => {
        const large = sharp({ create: { width: 8000, height: 6000, channels: 3, background: '#40c040' } });
        const chunks = extract(new Uint8Array(await large.png({ palette: true }).toBuffer()));
        chunks.splice(-1, 0, ...readTemplate('Wren.png').filter(isCard));
        const cardPath = path.join(charactersDir, 'Slow.png');
        fs.writeFileSync(cardPath, Buffer.from(encode(chunks)));
        const change = (field: string): Promise<Response> =>
            api.post('/api/characters/merge-attributes', {
                avatar: 'Slow.png',
                [field]: `a new ${field}`,
                data: { [field]: `a new ${field}` },
            });

        const first = change('personality');
        await new Promise((resolve) => setTimeout(resolve, 20));
        const second = await change('scenario');

        expect((await first).status).toBe(200);
        expect(second.status).toBe(200);
        expect(JSON.parse(read(fs.readFileSync(cardPath)))).toMatchObject({
            personality: 'a new personality',
            scenario: 'a new scenario',
        });
    });

    describe('an animated picture', () => {
        const animation = fs.readFileSync(path.join(TEMPLATE, 'characters', 'Flick.png'));
        const crop = encodeURIComponent(JSON.stringify({ x: 1, y: 1, width: 4, height: 4, want_resize: true }));

        /** A form with the animation as its file */
        const formWith = (fields: Record<string, string>, fileName = 'picture.png'): FormData => {
            const form = new FormData();
            for (const [key, value] of Object.entries(fields)) {
                form.append(key, value);
            }
            form.append('avatar', new Blob([new Uint8Array(animation)], { type: 'image/png' }), fileName);
            return form;
        };

        test('keeps its frames when it is uploaded for a new character, whatever the crop', async () => {
            const response = await api.post(`/api/characters/create?crop=${crop}`, formWith({ ch_name: 'Spark' }));

            expect(response.status).toBe(200);
            const stored = fs.readFileSync(path.join(charactersDir, await response.text()));
            expect(readAllButCard(stored)).toEqual(readAllButCard(animation));
            expect(JSON.parse(read(stored))).toMatchObject({ name: 'Spark' });
        });

        test('keeps its frames when it replaces the picture of a character', async () => {
            const cardPath = path.join(charactersDir, 'Mira.png');
            const card = JSON.parse(read(fs.readFileSync(cardPath)));

            const response = await api.post(
                `/api/characters/edit-avatar?crop=${crop}`,
                formWith({ avatar_url: 'Mira.png' }),
            );

            expect(response.status).toBe(200);
            const stored = fs.readFileSync(cardPath);
            expect(readAllButCard(stored)).toEqual(readAllButCard(animation));
            expect(JSON.parse(read(stored))).toMatchObject({ name: card.name });
        });

        test('keeps its frames when it is imported, and when the card is saved after', async () => {
            const response = await api.post(
                '/api/characters/import',
                formWith({ file_type: 'png', preserved_name: 'Glint' }, 'Glint.png'),
            );

            expect(await response.json()).toEqual({ file_name: 'Glint' });
            const cardPath = path.join(charactersDir, 'Glint.png');
            expect(readAllButCard(fs.readFileSync(cardPath))).toEqual(readAllButCard(animation));

            await save('Glint');
            expect(readAllButCard(fs.readFileSync(cardPath))).toEqual(readAllButCard(animation));
        });

        test.each(['json', 'yaml'])('replacing a card from %s keeps its picture', async (format) => {
            const file = path.join(charactersDir, 'Existing.png');
            fs.writeFileSync(file, animation);
            const form = new FormData();
            form.set('file_type', format);
            form.set('preserved_name', 'Existing.png');
            const card = format === 'json' ? '{"name":"Updated"}' : 'name: Updated';
            form.set('avatar', new Blob([card]), `card.${format}`);

            expect(await api.postJson('/api/characters/import', form)).toEqual({ file_name: 'Existing' });
            const saved = fs.readFileSync(file);
            expect(JSON.parse(read(saved)).name).toBe('Updated');
            expect(readAllButCard(saved)).toEqual(readAllButCard(animation));
        });

        /** The two kinds of archive that hold a character, with a picture. */
        const archives: [string, string, (picture: Buffer) => ArchiveEntries][] = [
            [
                'CHARX',
                'charx',
                (picture) => ({
                    'card.json': {
                        spec: 'chara_card_v3',
                        spec_version: '3.0',
                        data: {
                            name: 'Ember',
                            assets: [{ type: 'icon', uri: 'embeded://assets/icon/main.png', name: 'main', ext: 'png' }],
                        },
                    },
                    'assets/icon/main.png': picture,
                }),
            ],
            [
                'BYAF',
                'byaf',
                (picture) => ({
                    'manifest.json': { characters: ['characters/character.json'], scenarios: [] },
                    'characters/character.json': {
                        name: 'Ember',
                        persona: 'A spark.',
                        images: [{ path: 'images/icon.png', label: '' }],
                    },
                    'characters/images/icon.png': picture,
                }),
            ],
        ];

        /** The stored file of the character that is imported from the archive */
        const importArchive = async (fileType: string, name: string, entries: ArchiveEntries): Promise<Buffer> => {
            const form = new FormData();
            form.append('file_type', fileType);
            form.append('preserved_name', name);
            form.append('avatar', new Blob([new Uint8Array(await zip(entries))]), `Ember.${fileType}`);

            const response = await api.post('/api/characters/import', form);

            expect(await response.json()).toEqual({ file_name: name });
            return fs.readFileSync(path.join(charactersDir, `${name}.png`));
        };

        test.each(archives)('keeps its frames when it is the picture of a %s file', async (_format, fileType, fill) => {
            const stored = await importArchive(fileType, `Ember-${fileType}`, fill(animation));

            expect(readAllButCard(stored)).toEqual(readAllButCard(animation));
            expect(JSON.parse(read(stored))).toMatchObject({ name: 'Ember' });
        });

        /** The file with that picture data, and with sound checksums */
        const withPictureData = (file: Buffer, data: string): Buffer =>
            Buffer.from(
                encode(
                    extract(new Uint8Array(file)).map((chunk) =>
                        chunk.name === 'IDAT' ? { name: 'IDAT', data: Buffer.from(data) } : chunk,
                    ),
                ),
            );

        // SillyTavern gave the default picture to every animation in an archive. A damaged one must still get it:
        // the card cannot be put in such a file, or the file shows nothing.
        test.each(
            archives.flatMap(([format, fileType, fill]) => [
                [format, 'that lacks its end', fileType, 'cut', fill(animation.subarray(0, -12))],
                [format, 'whose picture data is damaged', fileType, 'damaged', fill(withPictureData(animation, 'x'))],
                [
                    format,
                    'without picture data',
                    fileType,
                    'empty',
                    fill(
                        Buffer.from(
                            encode(extract(new Uint8Array(animation)).filter((chunk) => chunk.name !== 'IDAT')),
                        ),
                    ),
                ],
            ]),
        )(
            'a %s file with an animation %s gets the default picture',
            async (_format, _what, fileType, name, entries) => {
                const stored = await importArchive(fileType, `Ember-${fileType}-${name}`, entries);

                const defaultPicture = fs.readFileSync(path.join(REPO_ROOT, 'static', 'img', 'ai4.png'));
                expect(readAllButCard(stored)).toEqual(readAllButCard(defaultPicture));
                expect(JSON.parse(read(stored))).toMatchObject({ name: 'Ember' });
            },
        );
    });
});

describe('a reset of the account', () => {
    test('is not undone by a save of a character that is under way', async () => {
        const dataRoot = createDataRoot({ userTemplate: TEMPLATE });
        const server = await startServer({ dataRoot });
        try {
            const api = await new ApiClient(server.url).init();
            // A stored picture so large that its encoding is under way when the reset comes.
            const large = sharp({ create: { width: 8000, height: 6000, channels: 3, background: '#c0c040' } });
            const chunks = extract(new Uint8Array(await large.png({ palette: true }).toBuffer()));
            chunks.splice(-1, 0, ...readTemplate('Wren.png').filter(isCard));
            const cardPath = path.join(dataRoot, 'default-user', 'characters', 'Large.png');
            fs.writeFileSync(cardPath, Buffer.from(encode(chunks)));
            expect((await api.post('/api/users/reset-step1', {})).status).toBe(204);
            const code = /reset code is: (\S+)/.exec(server.readOutput())?.[1];

            const saving = api.post('/api/characters/merge-attributes', { avatar: 'Large.png' });
            await new Promise((resolve) => setTimeout(resolve, 20));
            const reset = await api.post('/api/users/reset-step2', { code });

            expect((await saving).status).toBe(200);
            expect(reset.status).toBe(204);
            expect(fs.existsSync(cardPath)).toBe(false);
        } finally {
            await server.stop();
            fs.rmSync(dataRoot, { recursive: true, force: true });
        }
    }, 60_000);
});
