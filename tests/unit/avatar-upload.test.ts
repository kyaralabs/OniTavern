/**
 * Starts the real server and uploads persona avatars: what is stored, what is refused, and that the uploaded
 * file does not stay behind.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import sharp from 'sharp';

import { ApiClient, createDataRoot, startServer } from '../util/test-server.ts';

describe('POST /api/avatars/upload', () => {
    let dataRoot: string;
    let avatarsDir: string;
    let server: Awaited<ReturnType<typeof startServer>>;
    let api: ApiClient;

    beforeAll(async () => {
        dataRoot = createDataRoot();
        avatarsDir = path.join(dataRoot, 'default-user', 'User Avatars');
        server = await startServer({ dataRoot });
        api = await new ApiClient(server.url).init();
    }, 60_000);

    afterAll(async () => {
        await server?.stop();
        if (dataRoot) {
            fs.rmSync(dataRoot, { recursive: true, force: true });
        }
    });

    /** Send the crop as the avatar dialog does. */
    function upload(
        file: Buffer,
        { crop, overwriteName }: { crop?: object; overwriteName?: string } = {},
    ): Promise<Response> {
        const form = new FormData();
        form.set('avatar', new Blob([new Uint8Array(file)]), 'upload');
        if (overwriteName) {
            form.set('overwrite_name', overwriteName);
        }
        const query = crop ? `?crop=${encodeURIComponent(JSON.stringify(crop))}` : '';
        return api.post(`/api/avatars/upload${query}`, form);
    }

    /** Uploaded files that the server has not removed */
    const leftUploads = (): string[] => fs.readdirSync(path.join(dataRoot, '_uploads'));

    test.each(['/api/users/login', '/api/ping', '/api/settings/save'])(
        'even a single avatar is refused on %s',
        async (endpoint) => {
            const form = new FormData();
            form.set('avatar', new Blob(['image']), 'avatar.png');
            const response = await api.post(endpoint, form);
            expect(response.status).toBe(400);
            expect(await response.text()).toBe('This route does not accept files.');
            expect(leftUploads()).toEqual([]);
        },
    );

    test('several small form fields share the request limit', async () => {
        const form = new FormData();
        const field = 'x'.repeat(4 * 1024 * 1024);
        form.set('first', field);
        form.set('second', field);
        const response = await api.post('/api/ping', form);
        expect(response.status).toBe(413);
        expect(await response.text()).toBe('Multipart form exceeds the 8 MiB limit.');
    });

    test('an oversized avatar leaves no partial upload', async () => {
        const chunk = new Blob([new Uint8Array(1024 * 1024)]);
        const form = new FormData();
        form.set('avatar', new Blob([...Array(32).fill(chunk), '!']), 'large.png');
        const response = await api.post('/API/Avatars//Upload/?crop={}', form);
        expect(response.status).toBe(413);
        expect(await response.text()).toBe('Uploaded file exceeds the 32 MiB limit.');
        expect(leftUploads()).toEqual([]);
    });

    const picture = () => sharp({ create: { width: 60, height: 40, channels: 3, background: '#4080c0' } });

    test('stores a cropped picture as a PNG of the standard avatar size', async () => {
        const crop = { x: 10.2, y: 0.4, width: 26.6, height: 39.9, rotate: 0, scaleX: 1, scaleY: 1, want_resize: true };

        const response = await upload(await picture().jpeg().toBuffer(), { crop });

        expect(response.status).toBe(200);
        const { path: name } = await response.json();
        expect(name).toMatch(/^\d+\.png$/);
        expect(await sharp(path.join(avatarsDir, name)).metadata()).toMatchObject({
            format: 'png',
            width: 512,
            height: 768,
        });
        expect(leftUploads()).toEqual([]);
    });

    test('stores a picture without a crop at its own size, under the name it replaces', async () => {
        const response = await upload(await picture().webp().toBuffer(), { overwriteName: 'me.png' });

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ path: 'me.png' });
        expect(await sharp(path.join(avatarsDir, 'me.png')).metadata()).toMatchObject({
            format: 'png',
            width: 60,
            height: 40,
        });
    });

    test('stores the first frame of an animation', async () => {
        const frames = Buffer.concat([Buffer.alloc(8 * 8 * 3, 200), Buffer.alloc(8 * 8 * 3, 20)]);
        const animation = await sharp(frames, { raw: { width: 8, height: 16, channels: 3, pageHeight: 8 } })
            .webp({ lossless: true })
            .toBuffer();

        const response = await upload(animation, { overwriteName: 'still.png' });

        expect(response.status).toBe(200);
        expect(await sharp(path.join(avatarsDir, 'still.png')).metadata()).toMatchObject({ width: 8, height: 8 });
    });

    test('refuses a PNG that lacks a part of its picture, and keeps the avatar it would have replaced', async () => {
        const noise = Buffer.from(Array.from({ length: 60 * 40 * 3 }, (_, index) => (index * 7919) % 251));
        const whole = await sharp(noise, { raw: { width: 60, height: 40, channels: 3 } })
            .png()
            .toBuffer();
        await upload(await picture().png().toBuffer(), { overwriteName: 'kept.png' });
        const kept = fs.readFileSync(path.join(avatarsDir, 'kept.png'));

        const response = await upload(whole.subarray(0, whole.length / 2), { overwriteName: 'kept.png' });

        expect(response.status).toBe(400);
        expect(fs.readFileSync(path.join(avatarsDir, 'kept.png'))).toEqual(kept);
        expect(leftUploads()).toEqual([]);
    });

    describe('a request that comes while a large upload is encoded', () => {
        /** Send the second request once the server has read the upload, before it finishes encoding the picture. */
        async function duringLargeUpload(
            name: string,
            request: () => Promise<Response>,
        ): Promise<[Response, Response]> {
            const uploads = path.join(dataRoot, '_uploads');
            const large = await sharp({ create: { width: 4000, height: 4000, channels: 3, background: '#c04040' } })
                .png()
                .toBuffer();
            const read = new Promise<void>((resolve) => {
                const watcher = fs.watch(uploads, () => {
                    if (leftUploads().length === 0) {
                        watcher.close();
                        resolve();
                    }
                });
            });
            const answer = upload(large, { overwriteName: name });
            await read;
            return Promise.all([answer, request()]);
        }

        test('that replaces the avatar wins over it', async () => {
            const small = await picture().png().toBuffer();
            const answers = await duringLargeUpload('order.png', () => upload(small, { overwriteName: 'order.png' }));

            expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
            expect(await sharp(path.join(avatarsDir, 'order.png')).metadata()).toMatchObject({ width: 60 });
        });

        test('that deletes the avatar leaves it deleted', async () => {
            const answers = await duringLargeUpload('gone.png', () =>
                api.post('/api/avatars/delete', { avatar: 'gone.png' }),
            );

            expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
            expect(fs.existsSync(path.join(avatarsDir, 'gone.png'))).toBe(false);
        });
    });

    test.each([
        ['an SVG', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>'), undefined],
        ['a file that is not a picture', Buffer.from('not a picture'), undefined],
        ['a crop outside the picture', undefined, { x: 500, y: 0, width: 10, height: 10 }],
    ])('refuses %s, and removes the uploaded file', async (_what, file, crop) => {
        const response = await upload(file ?? (await picture().png().toBuffer()), { crop, overwriteName: 'no.png' });

        expect(response.status).toBe(400);
        expect(await response.text()).toBe('Is not a valid image');
        expect(fs.existsSync(path.join(avatarsDir, 'no.png'))).toBe(false);
        expect(leftUploads()).toEqual([]);
    });
});
