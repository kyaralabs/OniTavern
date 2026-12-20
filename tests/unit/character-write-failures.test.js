/**
 * Starts the real server on a copy of the golden user data folder and checks what happens when a character card
 * cannot be written: the route answers an error, and nothing that was saved before is moved or deleted.
 *
 * The write is made to fail with a character name too long for a file name (file systems stop at 255 bytes or
 * characters), with a stored card that is not a PNG, or with one that cannot be read.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { ApiClient, createDataRoot, REPO_ROOT, startServer } from '../util/test-server.js';

const FIXTURES = path.join(REPO_ROOT, 'tests', 'fixtures', 'golden-data');
const TEMPLATE = path.join(FIXTURES, 'default-user');
const IMPORTS = path.join(FIXTURES, 'imports');

/**
 * A name as long as a file name can be, so that adding `.png` makes it too long.
 * @param {string} letter A letter of its own for each test, so that no test sees what another left
 */
const tooLongName = (letter) => letter.repeat(255);

/**
 * @param {string} file Path of a file
 * @returns {boolean} Whether this process can read the file
 */
function canRead(file) {
    try {
        fs.accessSync(file, fs.constants.R_OK);
        return true;
    } catch {
        return false;
    }
}

describe('a character card that cannot be written', () => {
    /** @type {string} */
    let dataRoot;
    /** @type {string} */
    let charactersDir;
    /** @type {string} */
    let chatsDir;
    /** @type {Awaited<ReturnType<typeof startServer>>} */
    let server;
    /** @type {ApiClient} */
    let api;

    /** @returns {string[]} The names of the saved characters, sorted */
    const listCharacters = () => fs.readdirSync(charactersDir).sort();

    beforeAll(async () => {
        dataRoot = createDataRoot({ userTemplate: TEMPLATE });
        charactersDir = path.join(dataRoot, 'default-user', 'characters');
        chatsDir = path.join(dataRoot, 'default-user', 'chats');
        server = await startServer({ dataRoot });
        api = await new ApiClient(server.url).init();
    }, 60_000);

    afterAll(async () => {
        await server?.stop();
        if (dataRoot) {
            fs.rmSync(dataRoot, { recursive: true, force: true });
        }
    });

    test('rename answers an error, and keeps the character and its chats', async () => {
        const cardBefore = fs.readFileSync(path.join(charactersDir, 'Mira.png'));
        const charactersBefore = listCharacters();
        const chatsBefore = fs.readdirSync(path.join(chatsDir, 'Mira'));
        expect(chatsBefore.length).toBeGreaterThan(0);

        const newName = tooLongName('R');
        const response = await api.post('/api/characters/rename', { avatar_url: 'Mira.png', new_name: newName });

        expect(response.status).toBe(500);
        expect(listCharacters()).toEqual(charactersBefore);
        expect(fs.readFileSync(path.join(charactersDir, 'Mira.png')).equals(cardBefore)).toBe(true);
        expect(fs.readdirSync(path.join(chatsDir, 'Mira'))).toEqual(chatsBefore);
        expect(fs.existsSync(path.join(chatsDir, newName))).toBe(false);
    });

    test.each([
        ['avatar_url', { avatar_url: { name: 'Mira.png' }, new_name: 'Renamed' }],
        ['new_name', { avatar_url: 'Mira.png', new_name: { name: 'Renamed' } }],
    ])('rename answers 400 when %s is an object, and the server stays up', async (_field, body) => {
        const charactersBefore = listCharacters();

        const response = await api.post('/api/characters/rename', body);

        expect(response.status).toBe(400);
        expect(listCharacters()).toEqual(charactersBefore);
        // The server still answers: before, the error stopped it.
        const characters = await api.postJson('/api/characters/all');
        expect(characters.map((/** @type {{ avatar: string }} */ x) => x.avatar)).toContain('Mira.png');
    });

    test('rename answers 400 for a name with no character that a file name allows', async () => {
        const charactersBefore = listCharacters();

        const response = await api.post('/api/characters/rename', { avatar_url: 'Mira.png', new_name: '/' });

        // Before, the card was saved as `.png`, which the list of characters leaves out.
        expect(response.status).toBe(400);
        expect(listCharacters()).toEqual(charactersBefore);
    });

    test('create answers an error instead of the name of a character that was not saved', async () => {
        const charactersBefore = listCharacters();

        const response = await api.post('/api/characters/create', { ch_name: tooLongName('C') });

        expect(response.status).toBe(500);
        expect(listCharacters()).toEqual(charactersBefore);
    });

    test('import answers an error instead of the name of a character that was not saved', async () => {
        const charactersBefore = listCharacters();
        const form = new FormData();
        form.append('avatar', new Blob([JSON.stringify({ name: tooLongName('I'), description: '' })]), 'card.json');
        form.append('file_type', 'json');

        const response = await api.post('/api/characters/import', form);

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ error: true });
        expect(listCharacters()).toEqual(charactersBefore);
    });

    test('a rejected filename and a broken PNG both leave no temporary upload', async () => {
        const form = new FormData();
        form.set('avatar', new Blob(['broken']), 'broken.png');
        form.set('ch_name', 'Invalid');
        form.set('file_name', 'bad/path');
        const uploads = path.join(dataRoot, '_uploads');
        expect((await api.post('/api/characters/create', form)).status).toBe(400);
        expect(fs.readdirSync(uploads)).toEqual([]);

        form.set('file_type', 'png');
        expect(await api.postJson('/api/characters/import', form)).toEqual({ error: true });
        expect(fs.readdirSync(uploads)).toEqual([]);
    });

    test('a CharX import keeps the sprites the character already has', async () => {
        // Kestrel.charx holds a `joy` sprite, which replaces the one the character has when the import works.
        const spritePath = path.join(charactersDir, 'Kestrel', 'joy.jpg');
        fs.mkdirSync(path.dirname(spritePath), { recursive: true });
        fs.writeFileSync(spritePath, 'the sprite the user had');
        const form = new FormData();
        form.append('avatar', new Blob([fs.readFileSync(path.join(IMPORTS, 'Kestrel.charx'))]), 'Kestrel.charx');
        form.append('file_type', 'charx');
        form.append('preserved_name', tooLongName('X'));

        const response = await api.post('/api/characters/import', form);

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ error: true });
        expect(fs.readdirSync(path.dirname(spritePath))).toEqual(['joy.jpg']);
        expect(fs.readFileSync(spritePath, 'utf8')).toBe('the sprite the user had');
    });

    test('the routes that change a saved card answer an error when it can be read but not written', async () => {
        // The longest name a file can have: the card can be read, but the temporary file that a save writes
        // next to it has a longer name.
        const avatar = `${'L'.repeat(251)}.png`;
        const cardPath = path.join(charactersDir, avatar);
        fs.copyFileSync(path.join(TEMPLATE, 'characters', 'Mira.png'), cardPath);
        const cardBefore = fs.readFileSync(cardPath);

        const merge = await api.post('/api/characters/merge-attributes', { avatar, data: { creator: 'Someone' } });
        expect(merge.status).toBe(500);

        const bulkMerge = await api.postJson('/api/characters/merge-attributes', {
            avatars: [avatar, 'Bram.png'],
            data: { data: { creator: 'Someone' } },
        });
        expect(bulkMerge).toEqual({ updated: ['Bram.png'], skipped: [], failed: [avatar] });

        expect(fs.readFileSync(cardPath).equals(cardBefore)).toBe(true);
    });

    test('edit answers an error when the stored card is not a PNG', async () => {
        const brokenCard = Buffer.from('not a PNG');
        fs.writeFileSync(path.join(charactersDir, 'Broken.png'), brokenCard);

        const response = await api.post('/api/characters/edit', { ch_name: 'Broken', avatar_url: 'Broken.png' });

        expect(response.status).toBe(500);
        expect(fs.readFileSync(path.join(charactersDir, 'Broken.png')).equals(brokenCard)).toBe(true);
    });

    test('edit decodes a stored picture in another format, and saves the card as a PNG', async () => {
        // A GIF of one pixel, stored under a PNG name: the image library decodes it by what it holds.
        const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
        const cardPath = path.join(charactersDir, 'Gif.png');
        fs.writeFileSync(cardPath, gif);

        const response = await api.post('/api/characters/edit', { ch_name: 'Gif', avatar_url: 'Gif.png' });

        expect(response.status).toBe(200);
        const savedCard = fs.readFileSync(cardPath);
        expect(savedCard.subarray(0, 8).toString('latin1')).toBe('\x89PNG\r\n\x1a\n');
        // The size of the GIF, not of the default avatar that stands in for a picture that cannot be read.
        expect([savedCard.readUInt32BE(16), savedCard.readUInt32BE(20)]).toEqual([1, 1]);
        const saved = await api.postJson('/api/characters/get', { avatar_url: 'Gif.png' });
        expect(saved.name).toBe('Gif');
    });

    test('rename and edit answer an error when the stored card cannot be read, and keep it', async ({ skip }) => {
        const cardPath = path.join(charactersDir, 'Locked.png');
        fs.copyFileSync(path.join(TEMPLATE, 'characters', 'Mira.png'), cardPath);
        const cardBefore = fs.readFileSync(cardPath);
        // Listing the characters reads the card, so the rename has its text and fails on the picture alone.
        await api.postJson('/api/characters/all', {});
        fs.chmodSync(cardPath, 0o000);

        try {
            // Taking away the right to read the file only works where the file system has such rights and
            // they bind the user: not on Windows, not for root, not on some mounts.
            if (canRead(cardPath)) {
                skip();
            }

            const rename = await api.post('/api/characters/rename', {
                avatar_url: 'Locked.png',
                new_name: 'Unlocked',
            });
            expect(rename.status).toBe(500);

            const edit = await api.post('/api/characters/edit', { ch_name: 'Mira', avatar_url: 'Locked.png' });
            expect(edit.status).toBe(500);
        } finally {
            if (fs.existsSync(cardPath)) {
                fs.chmodSync(cardPath, 0o644);
            }
        }

        expect(fs.existsSync(path.join(charactersDir, 'Unlocked.png'))).toBe(false);
        expect(fs.readFileSync(cardPath).equals(cardBefore)).toBe(true);
    });
});
