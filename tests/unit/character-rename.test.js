/**
 * Starts the real server on a copy of the golden data and checks character filenames, thumbnails and chats.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import sharp from 'sharp';

import { ApiClient, createDataRoot, REPO_ROOT, startServer } from '../util/test-server.js';

const TEMPLATE = path.join(REPO_ROOT, 'tests', 'fixtures', 'golden-data', 'default-user');

describe('renaming and duplicating characters', () => {
    /** @type {string} */
    let userDir;
    /** @type {Awaited<ReturnType<typeof startServer>>} */
    let server;
    /** @type {ApiClient} */
    let api;

    beforeEach(async () => {
        const dataRoot = createDataRoot({ userTemplate: TEMPLATE });
        userDir = path.join(dataRoot, 'default-user');
        server = await startServer({ dataRoot });
        api = await new ApiClient(server.url).init();
    }, 60_000);

    afterEach(async () => {
        await server?.stop();
        if (userDir) {
            fs.rmSync(path.dirname(userDir), { recursive: true, force: true });
        }
    });

    test('duplicating an avatar ending in an underscore skips occupied names and keeps both cards', async () => {
        const folder = path.join(userDir, 'characters');
        const source = fs.readFileSync(path.join(folder, 'Mira.png'));
        const other = fs.readFileSync(path.join(folder, 'Bram.png'));
        fs.writeFileSync(path.join(folder, 'Mira_.png'), source);
        fs.writeFileSync(path.join(folder, 'Mira__1.png'), other);

        const duplicate = () => api.postJson('/api/characters/duplicate', { avatar_url: 'Mira_.png' });
        expect(await duplicate()).toEqual({ path: 'Mira__2.png' });
        expect(await duplicate()).toEqual({ path: 'Mira__3.png' });
        expect(fs.readFileSync(path.join(folder, 'Mira__1.png'))).toEqual(other);
        for (const name of ['Mira_.png', 'Mira__2.png', 'Mira__3.png']) {
            expect(fs.readFileSync(path.join(folder, name))).toEqual(source);
        }
    });

    test('a large copy number increments exactly', async () => {
        const folder = path.join(userDir, 'characters');
        const avatar = 'Mira_12345678901234567890.png';
        fs.copyFileSync(path.join(folder, 'Mira.png'), path.join(folder, avatar));

        const copy = await api.postJson('/api/characters/duplicate', { avatar_url: avatar });
        expect(copy.path).toBe('Mira_12345678901234567891.png');
    });

    /**
     * @param {string} file Name of the picture of a character
     * @returns {Promise<Buffer | number>} Its thumbnail, or the status when there is none
     */
    async function thumbnail(file) {
        const response = await api.get(`/thumbnail?type=avatar&file=${encodeURIComponent(file)}`);
        return response.status === 200 ? Buffer.from(await response.arrayBuffer()) : response.status;
    }

    /**
     * @param {Buffer | number} picture An encoded picture
     * @returns {Promise<Buffer>} Its pixels
     */
    const pixels = (picture) => sharp(/** @type {Buffer} */ (picture)).raw().toBuffer();

    /**
     * @param {string} avatar Name of the picture of a character
     * @param {string} newName The name to give it
     * @returns {Promise<string>} The name of its picture after the rename
     */
    async function rename(avatar, newName) {
        return (await api.postJson('/api/characters/rename', { avatar_url: avatar, new_name: newName })).avatar;
    }

    test('the old name has no thumbnail, and a new character of that name shows its own picture', async () => {
        const before = await pixels(await thumbnail('Mira.png'));

        expect(await rename('Mira.png', 'Ada')).toBe('Ada.png');

        // Before, the thumbnail of the picture that was renamed was still answered for its old name.
        expect(await thumbnail('Mira.png')).toBe(404);
        expect((await pixels(await thumbnail('Ada.png'))).equals(before)).toBe(true);

        const red = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } })
            .png()
            .toBuffer();
        const form = new FormData();
        form.set('ch_name', 'Mira');
        form.set('avatar', new Blob([red]), 'red.png');
        expect(await (await api.post('/api/characters/create', form)).text()).toBe('Mira.png');

        const { channels } = await sharp(/** @type {Buffer} */ (await thumbnail('Mira.png'))).stats();
        // Red, give or take what the encoding of the thumbnail changes.
        const [r, g, b] = channels.map((x) => x.mean);
        expect(r).toBeGreaterThan(200);
        expect(Math.max(g, b)).toBeLessThan(50);
    });

    test('a name whose picture is gone shows the picture of the character renamed to it', async () => {
        expect(await thumbnail('Bram.png')).toBeInstanceOf(Buffer);
        const wren = await pixels(await thumbnail('Wren.png'));
        // The picture of Bram is removed without the server, so its thumbnail stays.
        fs.unlinkSync(path.join(userDir, 'characters', 'Bram.png'));

        expect(await rename('Wren.png', 'Bram')).toBe('Bram.png');

        expect((await pixels(await thumbnail('Bram.png'))).equals(wren)).toBe(true);
    });

    /**
     * @param {string} avatar Name of the picture of a character
     * @returns {Promise<string[]>} The chats the server lists for it
     */
    const chatsOf = async (avatar) =>
        (await api.postJson('/api/characters/chats', { avatar_url: avatar, simple: true }))
            .map((/** @type {{ file_name: string }} */ x) => x.file_name)
            .sort();

    /** @returns {string[]} The files in the chats folder of a name */
    const chatFolder = (/** @type {string} */ name) => fs.readdirSync(path.join(userDir, 'chats', name)).sort();

    /** Deletes Vela and keeps her chats, as the app does when the user chooses to keep them. */
    async function deleteVelaKeepingChats() {
        const response = await api.post('/api/characters/delete', { avatar_url: 'Vela.png', delete_chats: false });
        expect(response.status).toBe(200);
    }

    test('to the name of a character deleted with its chats kept, numbers the file and keeps both histories', async () => {
        const mira = await chatsOf('Mira.png');
        const vela = chatFolder('Vela');
        expect(mira).toHaveLength(2);
        expect(vela).toHaveLength(1);
        await deleteVelaKeepingChats();

        // Before, the answer was Vela.png: Mira's chats stayed in a folder of no character, and Vela's were listed.
        expect(await rename('Mira.png', 'Vela')).toBe('Vela1.png');

        expect((await api.postJson('/api/characters/get', { avatar_url: 'Vela1.png' })).name).toBe('Vela');
        expect(await chatsOf('Vela1.png')).toEqual(mira);
        expect(chatFolder('Vela')).toEqual(vela);
        expect(fs.existsSync(path.join(userDir, 'chats', 'Mira'))).toBe(false);
    });

    test('numbers on past a name taken by a card or by a chats folder', async () => {
        await deleteVelaKeepingChats();
        expect(await (await api.post('/api/characters/create', { ch_name: 'Vela1' })).text()).toBe('Vela1.png');
        fs.mkdirSync(path.join(userDir, 'chats', 'Vela2'));

        expect(await rename('Mira.png', 'Vela')).toBe('Vela3.png');
        expect(chatFolder('Vela2')).toEqual([]);
    });

    test('a new character of that name still takes the chats a deleted one left', async () => {
        const vela = chatFolder('Vela');
        await deleteVelaKeepingChats();

        expect(await (await api.post('/api/characters/create', { ch_name: 'Vela' })).text()).toBe('Vela.png');

        expect(await chatsOf('Vela.png')).toEqual(vela);
    });
});
