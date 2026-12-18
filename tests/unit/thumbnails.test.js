/**
 * Starts the real server on a copy of the golden user data folder and asks for thumbnails, and for what the server
 * says about a picture: what a still picture gets, and that an animation is given as it is, never as a still of
 * its first frame.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import extract from 'png-chunks-extract';
import sharp from 'sharp';

import encode from '../../src/png/encode.js';
import { ApiClient, createDataRoot, REPO_ROOT, startServer } from '../util/test-server.js';

const TEMPLATE = path.join(REPO_ROOT, 'tests', 'fixtures', 'golden-data', 'default-user');

describe('the pictures of a user', () => {
    /** @type {string} */
    let userDir;
    /** @type {Awaited<ReturnType<typeof startServer>>} */
    let server;
    /** @type {ApiClient} */
    let api;

    beforeAll(async () => {
        const dataRoot = createDataRoot({ userTemplate: TEMPLATE });
        userDir = path.join(dataRoot, 'default-user');
        server = await startServer({ dataRoot });
        api = await new ApiClient(server.url).init();
    }, 60_000);

    afterAll(async () => {
        await server?.stop();
        if (userDir) {
            fs.rmSync(path.dirname(userDir), { recursive: true, force: true });
        }
    });

    /**
     * @param {string} name Name of a card of the golden data
     * @returns {{ name: string, data: Uint8Array }[]} Its PNG chunks
     */
    const chunksOf = (name) => extract(new Uint8Array(fs.readFileSync(path.join(TEMPLATE, 'characters', name))));

    /** @param {string} text Text of a comment */
    const comment = (text) => ({ name: 'tEXt', data: Buffer.from(`Comment\0${text}`, 'latin1') });

    /** The modification time that the last file of a test was given, in seconds. */
    let lastTime = Math.ceil(Date.now() / 1000);

    /**
     * Gives a file a modification time that no other file of the tests has. The server knows that a picture was
     * replaced by its time, and two files that are written within a few milliseconds can have the same one.
     * @param {string} filePath Path of the file
     */
    function stamp(filePath) {
        lastTime++;
        fs.utimesSync(filePath, lastTime, lastTime);
    }

    /**
     * @param {'characters'|'backgrounds'} folder Folder of the user
     * @param {string} name Name of the file
     * @param {Uint8Array|string} file What it holds
     */
    function store(folder, name, file) {
        fs.writeFileSync(path.join(userDir, folder, name), file);
        stamp(path.join(userDir, folder, name));
    }

    /**
     * @param {number} width Width
     * @param {number} height Height
     * @param {string} color Colour
     * @returns {Promise<Buffer>} A PNG of that colour
     */
    const pngOf = (width, height, color) =>
        sharp({ create: { width, height, channels: 3, background: color } })
            .png()
            .toBuffer();

    /**
     * @param {string} name Name of a background
     * @param {Uint8Array} file Picture file
     * @returns {FormData} The form that uploads the background
     */
    function uploadOf(name, file) {
        const form = new FormData();
        form.append('avatar', new Blob([new Uint8Array(file)]), name);
        return form;
    }

    /**
     * Puts a pipe where a background goes. The server waits when it reads the background, until the test gives the
     * picture, so a test can do something while the server is certain to be reading. Waiting for some time does not
     * promise that: on a busy machine the server is done before the test goes on.
     * @param {string} name Name of the background
     * @returns {{ read: Promise<void>, remove: () => void, give: (file: Uint8Array) => Promise<void> }} `read`
     * resolves once the server reads the background, `remove` takes the pipe out of the folder, and `give` hands
     * the server the picture that it waits for
     */
    function pipeAt(name) {
        const pipePath = path.join(userDir, 'backgrounds', name);
        execFileSync('mkfifo', [pipePath]);
        stamp(pipePath);
        // Opening a pipe to write to it waits until something reads it.
        const opened = fs.promises.open(pipePath, 'w');
        return {
            read: opened.then(() => {}),
            remove: () => fs.unlinkSync(pipePath),
            give: async (file) => {
                const pipe = await opened;
                await pipe.writeFile(file);
                await pipe.close();
            },
        };
    }

    /** Windows has no pipes in a folder, so the tests that need one are skipped there. */
    const HAS_NO_PIPES = process.platform === 'win32';

    /** @returns {Promise<Buffer>} An animated WebP of two frames */
    const animatedWebp = () =>
        sharp(Buffer.concat([Buffer.alloc(8 * 8 * 3, 200), Buffer.alloc(8 * 8 * 3, 20)]), {
            raw: { width: 8, height: 16, channels: 3, pageHeight: 8 },
        })
            .webp({ lossless: true })
            .toBuffer();

    /** @returns {Buffer} Flick's animated card, with a text so long that the animation is announced late */
    function lateAnimatedPng() {
        const chunks = chunksOf('Flick.png');
        chunks.splice(1, 0, comment('x'.repeat(500)));
        return Buffer.from(encode(chunks));
    }

    describe('GET /thumbnail', () => {
        /**
         * @param {'avatar'|'bg'} type Kind of thumbnail
         * @param {string} file Name of the picture
         * @returns {Promise<{ status: number, body: Buffer }>} Answer of the server
         */
        async function getThumbnail(type, file) {
            const response = await api.get(`/thumbnail?type=${type}&file=${encodeURIComponent(file)}`);
            return { status: response.status, body: Buffer.from(await response.arrayBuffer()) };
        }

        /**
         * @param {'avatar'|'bg'} type Kind of thumbnail
         * @param {string} file Name of the picture
         * @returns {boolean} Whether a thumbnail of it is stored
         */
        const hasStoredThumbnail = (type, file) => fs.existsSync(path.join(userDir, 'thumbnails', type, file));

        test('gives a card a JPEG of the size of an avatar thumbnail, and stores it', async () => {
            const { status, body } = await getThumbnail('avatar', 'Wren.png');

            expect(status).toBe(200);
            expect(await sharp(body).metadata()).toMatchObject({ format: 'jpeg', width: 96, height: 144 });
            expect(fs.readFileSync(path.join(userDir, 'thumbnails', 'avatar', 'Wren.png'))).toEqual(body);
        });

        test('gives a background a thumbnail of its own shape', async () => {
            const wide = sharp({ create: { width: 300, height: 100, channels: 3, background: '#4080c0' } });
            store('backgrounds', 'wide.png', await wide.png().toBuffer());

            const { status, body } = await getThumbnail('bg', 'wide.png');

            expect(status).toBe(200);
            // Three times as wide as high, with about the 14400 pixels of the 160 × 90 that the settings ask for.
            expect(await sharp(body).metadata()).toMatchObject({ format: 'jpeg', width: 208, height: 69 });
        });

        describe('gives an animation as it is', () => {
            test('for an animated card', async () => {
                const { status, body } = await getThumbnail('avatar', 'Flick.png');

                expect(status).toBe(200);
                expect(body).toEqual(fs.readFileSync(path.join(userDir, 'characters', 'Flick.png')));
                expect(hasStoredThumbnail('avatar', 'Flick.png')).toBe(false);
            });

            test('for an animated card that says so after a long text', async () => {
                const file = lateAnimatedPng();
                store('characters', 'Late.png', file);

                const { status, body } = await getThumbnail('avatar', 'Late.png');

                expect(status).toBe(200);
                expect(body).toEqual(file);
                expect(hasStoredThumbnail('avatar', 'Late.png')).toBe(false);
            });

            test('for an animated WebP background', async () => {
                const file = await animatedWebp();
                store('backgrounds', 'moving.webp', file);

                const { status, body } = await getThumbnail('bg', 'moving.webp');

                expect(status).toBe(200);
                expect(body).toEqual(file);
                expect(hasStoredThumbnail('bg', 'moving.webp')).toBe(false);
            });
        });

        test('gives a thumbnail to a still card whose text holds the name of the animation chunk', async () => {
            const chunks = chunksOf('Wren.png');
            chunks.splice(1, 0, comment('acTL'));
            store('characters', 'Named.png', Buffer.from(encode(chunks)));

            const { status, body } = await getThumbnail('avatar', 'Named.png');

            expect(status).toBe(200);
            expect(await sharp(body).metadata()).toMatchObject({ format: 'jpeg', width: 96, height: 144 });
        });

        test.skipIf(HAS_NO_PIPES)(
            'stores no thumbnail of a background that is deleted while its thumbnail is made',
            async () => {
                const pipe = pipeAt('deleted.png');
                const thumbnail = getThumbnail('bg', 'deleted.png');
                await pipe.read;
                const deletion = await api.post('/api/backgrounds/delete', { bg: 'deleted.png' });
                await pipe.give(await pngOf(400, 300, '#c04040'));

                expect(deletion.status).toBe(200);
                expect((await thumbnail).status).toBe(404);
                expect(hasStoredThumbnail('bg', 'deleted.png')).toBe(false);
            },
        );

        test.skipIf(HAS_NO_PIPES)(
            'gives the thumbnail of the background that replaced one while its thumbnail was made',
            async () => {
                const pipe = pipeAt('replaced.png');
                const thumbnail = getThumbnail('bg', 'replaced.png');
                await pipe.read;
                // An upload writes into the file that is there, so the pipe goes first.
                pipe.remove();
                const form = uploadOf('replaced.png', await pngOf(1000, 600, '#4080c0'));
                const upload = await api.post('/api/backgrounds/upload', form);
                await pipe.give(await pngOf(400, 300, '#c04040'));
                const { status, body } = await thumbnail;

                expect(upload.status).toBe(200);
                expect(status).toBe(200);
                // A thumbnail, not the file itself, and of the new picture.
                const { data, info } = await sharp(body).raw().toBuffer({ resolveWithObject: true });
                expect(info).toMatchObject({ format: 'raw', width: 155, height: 93 });
                expect([...data.subarray(0, 3)]).toEqual([0x40, 0x80, 0xc0]);
                expect(fs.readFileSync(path.join(userDir, 'thumbnails', 'bg', 'replaced.png'))).toEqual(body);
            },
        );

        test.skipIf(HAS_NO_PIPES)('gives the file itself for a background that keeps being replaced', async () => {
            const uploaded = await pngOf(1000, 600, '#4080c0');
            let pipe = pipeAt('restless.png');
            const thumbnail = getThumbnail('bg', 'restless.png');

            // The background is replaced each of the three times that the server reads it.
            for (let time = 1; time <= 3; time++) {
                await pipe.read;
                pipe.remove();
                await api.post('/api/backgrounds/upload', uploadOf('restless.png', uploaded));
                const read = pipe;
                if (time < 3) {
                    fs.unlinkSync(path.join(userDir, 'backgrounds', 'restless.png'));
                    pipe = pipeAt('restless.png');
                }
                await read.give(await pngOf(400, 300, '#c04040'));
            }

            const { status, body } = await thumbnail;
            expect(status).toBe(200);
            expect(body).toEqual(uploaded);
            expect(hasStoredThumbnail('bg', 'restless.png')).toBe(false);
        });

        test('gives a file that is not a picture as it is, and answers 404 for a file that is not there', async () => {
            store('backgrounds', 'text.png', 'not a picture');

            expect(await getThumbnail('bg', 'text.png')).toEqual({ status: 200, body: Buffer.from('not a picture') });
            expect((await getThumbnail('bg', 'none.png')).status).toBe(404);
        });
    });

    describe('POST /api/image-metadata', () => {
        /**
         * @param {string} name Name of a background
         * @returns {Promise<any>} What the server says about it
         */
        const describeBackground = (name) =>
            api.postJson('/api/image-metadata', { path: `backgrounds/${name}`, type: 'bg' });

        test('gives the average colour and the shape of a still picture', async () => {
            const pixels = Buffer.alloc(640 * 400 * 3);
            for (let offset = 0; offset < pixels.length; offset += 3) {
                pixels.set((offset / 3) % 640 < 320 ? [0, 0, 0] : [200, 100, 50], offset);
            }
            const halves = sharp(pixels, { raw: { width: 640, height: 400, channels: 3 } });
            store('backgrounds', 'halves.png', await halves.png().toBuffer());

            expect(await describeBackground('halves.png')).toMatchObject({
                isAnimated: false,
                dominantColor: '#643219',
                aspectRatio: 1.6,
            });
        });

        /** @returns {Promise<any>} The index of what the server knows about the pictures */
        const readIndex = () => api.postJson('/api/image-metadata/all', {});

        /**
         * Asks the server about backgrounds, and does something once the server has read them and before it stores
         * what it read. One more background keeps the server there: a pipe, which it reads last.
         * @param {string[]} names Names of the backgrounds
         * @param {() => unknown} change What to do meanwhile
         * @returns {Promise<any>} What the server says about each background, by its path
         */
        async function describeDuring(names, change) {
            const pipe = pipeAt('read-last.png');
            const paths = [...names, 'read-last.png'].map((name) => `backgrounds/${name}`);
            const described = api.postJson('/api/image-metadata', { paths, type: 'bg' });
            await pipe.read;
            await change();
            pipe.remove();
            await pipe.give(await pngOf(3, 2, '#000000'));
            return await described;
        }

        test.skipIf(HAS_NO_PIPES)('keeps a folder that is made while a picture is read', async () => {
            store('backgrounds', 'read.png', await pngOf(40, 30, '#4080c0'));
            /** @type {any} */
            let folder;

            const answer = await describeDuring(['read.png'], async () => {
                folder = await api.postJson('/api/image-metadata/folders/create', { name: 'Made meanwhile' });
            });

            expect(await api.postJson('/api/image-metadata/folders/get', {})).toContainEqual(folder);
            expect(answer['backgrounds/read.png']).toMatchObject({ aspectRatio: 1.3333 });
        });

        test.skipIf(HAS_NO_PIPES)('stores nothing about a picture that is deleted while it is read', async () => {
            store('backgrounds', 'deleted.png', await pngOf(40, 30, '#4080c0'));

            await describeDuring(['deleted.png'], () => api.post('/api/backgrounds/delete', { bg: 'deleted.png' }));

            expect((await readIndex()).images).not.toHaveProperty(['backgrounds/deleted.png']);
        });

        test.skipIf(HAS_NO_PIPES)(
            'stores nothing under the old name of a picture that is renamed while it is read',
            async () => {
                store('backgrounds', 'old-name.png', await pngOf(40, 30, '#4080c0'));
                const names = { old_bg: 'old-name.png', new_bg: 'new-name.png' };

                await describeDuring(['old-name.png'], () => api.post('/api/backgrounds/rename', names));

                expect((await readIndex()).images).not.toHaveProperty(['backgrounds/old-name.png']);
            },
        );

        test.skipIf(HAS_NO_PIPES)('describes the picture that replaced one while it was read', async () => {
            store('backgrounds', 'swapped.png', await pngOf(40, 30, '#4080c0'));
            const form = uploadOf('swapped.png', await pngOf(30, 20, '#ff0000'));

            const answer = await describeDuring(['swapped.png'], () => api.post('/api/backgrounds/upload', form));

            expect(answer['backgrounds/swapped.png']).toMatchObject({ dominantColor: '#ff0000', aspectRatio: 1.5 });
            expect((await readIndex()).images['backgrounds/swapped.png']).toMatchObject({ dominantColor: '#ff0000' });
        });

        test.skipIf(HAS_NO_PIPES)(
            'describes a picture that it knew and that is replaced while another is read',
            async () => {
                store('backgrounds', 'known.png', await pngOf(30, 20, '#208040'));
                await describeBackground('known.png');
                const other = await pngOf(40, 20, '#ff0000');

                const answer = await describeDuring(['known.png'], () => store('backgrounds', 'known.png', other));

                expect(answer['backgrounds/known.png']).toMatchObject({ dominantColor: '#ff0000', aspectRatio: 2 });
            },
        );

        test.skipIf(HAS_NO_PIPES)(
            'describes each picture that is replaced while the ones before it are read',
            async () => {
                // The server knows three pictures. Each is replaced during another reading of the request.
                const names = ['first.png', 'second.png', 'third.png'];
                const paths = names.map((name) => `backgrounds/${name}`);
                for (const name of names) {
                    store('backgrounds', name, await pngOf(30, 20, '#208040'));
                }
                await api.postJson('/api/image-metadata', { paths, type: 'bg' });

                let pipe = pipeAt('read-again.png');
                const described = api.postJson('/api/image-metadata', {
                    paths: [...paths, 'backgrounds/read-again.png'],
                    type: 'bg',
                });
                for (const name of names) {
                    await pipe.read;
                    store('backgrounds', name, await pngOf(40, 20, '#ff0000'));
                    // Another pipe is another file, which the server reads again, after the picture that was replaced.
                    const read = pipe;
                    read.remove();
                    if (name !== 'third.png') {
                        pipe = pipeAt('read-again.png');
                    }
                    await read.give(await pngOf(3, 2, '#000000'));
                }

                const answer = await described;
                for (const picturePath of paths) {
                    expect(answer[picturePath]).toMatchObject({ dominantColor: '#ff0000', aspectRatio: 2 });
                }
            },
        );

        test.skipIf(HAS_NO_PIPES)('answers with the folders that a picture has at the end', async () => {
            store('backgrounds', 'in-index.png', await pngOf(30, 20, '#208040'));
            await describeBackground('in-index.png');
            store('backgrounds', 'new.png', await pngOf(40, 30, '#4080c0'));
            const folder = await api.postJson('/api/image-metadata/folders/create', { name: 'Filled meanwhile' });
            const paths = ['backgrounds/in-index.png', 'backgrounds/new.png'];

            const answer = await describeDuring(['in-index.png', 'new.png'], () =>
                api.postJson('/api/image-metadata/folders/assign', { id: folder.id, paths }),
            );

            expect(answer).toMatchObject({
                'backgrounds/in-index.png': { folderIds: [folder.id] },
                'backgrounds/new.png': { folderIds: [folder.id] },
            });
        });

        test('does not take an index that it cannot read for an empty one', async () => {
            const indexPath = path.join(userDir, 'image-metadata.json');
            fs.renameSync(indexPath, `${indexPath}.kept`);
            fs.mkdirSync(indexPath);

            try {
                expect((await api.post('/api/image-metadata/folders/get', {})).status).toBe(500);
            } finally {
                fs.rmdirSync(indexPath);
                fs.renameSync(`${indexPath}.kept`, indexPath);
            }
        });

        test('gives a picture that is turned the shape that it is shown in', async () => {
            const turned = sharp({ create: { width: 300, height: 100, channels: 3, background: '#4080c0' } });
            store('backgrounds', 'turned.png', await turned.withMetadata({ orientation: 6 }).png().toBuffer());

            expect(await describeBackground('turned.png')).toMatchObject({ aspectRatio: 0.3333 });
        });

        test.each([
            ['an animated WebP', 'animated.webp', animatedWebp],
            ['an animated PNG that says so after a long text', 'late.png', lateAnimatedPng],
        ])('says that %s is animated, and gives it grey for a colour', async (_what, name, makeFile) => {
            store('backgrounds', name, await makeFile());

            expect(await describeBackground(name)).toMatchObject({ isAnimated: true, dominantColor: '#808080' });
        });

        test('gives grey for the colour of a picture that it does not read', async () => {
            store('backgrounds', 'drawing.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="30" height="20"/>');

            expect(await describeBackground('drawing.svg')).toMatchObject({
                isAnimated: false,
                dominantColor: '#808080',
                aspectRatio: 1.5,
            });
        });
    });
});
