/**
 * Checks the rules of the images module: which formats it reads, how it turns, crops and limits a picture, and
 * what the PNG it stores keeps.
 */
import fs from 'node:fs';
import { describe, expect, test } from 'vitest';
import sharp from 'sharp';
import * as BMP from 'bmp-ts';

import { avatarToPng, checkImages } from '../../src/images.js';
import encode from '../../src/png/encode.js';

const WIDTH = 30;
const HEIGHT = 20;

/**
 * A picture where every pixel differs from its neighbours, so that a crop or a turn that is off by one pixel
 * shows.
 * @param {number} [channels] 3 for RGB, 4 for RGBA
 * @returns {import('sharp').Sharp} Sharp instance of a 30×20 picture
 */
function picture(channels = 3) {
    const pixels = Buffer.alloc(WIDTH * HEIGHT * channels);
    for (let y = 0; y < HEIGHT; y++) {
        for (let x = 0; x < WIDTH; x++) {
            pixels.set([x * 8, y * 12, (x + y) * 5, 255 - x * 4].slice(0, channels), (y * WIDTH + x) * channels);
        }
    }
    return sharp(pixels, { raw: { width: WIDTH, height: HEIGHT, channels: /** @type {3|4} */ (channels) } });
}

/**
 * @param {Buffer} image Picture file
 * @returns {Promise<{ pixels: Buffer, width: number, height: number, channels: number }>} Its pixels, as stored
 */
async function decode(image) {
    const { data, info } = await sharp(image).raw().toBuffer({ resolveWithObject: true });
    return { pixels: data, width: info.width, height: info.height, channels: info.channels };
}

/**
 * @param {number} width Width in the header
 * @param {number} height Height in the header
 * @returns {Buffer} A PNG whose header gives that size, with no rows
 */
function pngOfSize(width, height) {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header.set([8, 2, 0, 0, 0], 8);
    return Buffer.from(
        encode([
            { name: 'IHDR', data: header },
            { name: 'IDAT', data: Buffer.from('789c030000000001', 'hex') },
            { name: 'IEND', data: Buffer.alloc(0) },
        ]),
    );
}

/**
 * @param {number} width Width in the header
 * @param {number} height Height in the header
 * @returns {Buffer} A BMP of one pixel whose header gives that size
 */
function bmpOfSize(width, height) {
    const bmp = BMP.encode({ data: Buffer.alloc(4), width: 1, height: 1, bitPP: 24 }).data;
    bmp.writeInt32LE(width, 18);
    bmp.writeInt32LE(height, 22);
    return bmp;
}

/**
 * @param {number} width Width of the canvas and of the frame
 * @param {number} height Height of the canvas and of the frame
 * @returns {Buffer} A GIF of 28 bytes that gives that size, with one frame that holds one pixel
 */
function gifOfSize(width, height) {
    const gif = Buffer.from('474946383961000000000000002c000000000000000002024c01003b', 'hex');
    gif.writeUInt16LE(width, 6);
    gif.writeUInt16LE(height, 8);
    gif.writeUInt16LE(width, 18);
    gif.writeUInt16LE(height, 20);
    return gif;
}

/**
 * @param {number} width Width
 * @param {number} height Height
 * @param {boolean} [isFloat] Store each pixel as a floating-point number of 32 bits, where it is otherwise a byte
 * @returns {Buffer} A grey TIFF that is not compressed, with its directory before its pixels, which all have
 * the value 200, or 0.5 as a floating-point number
 */
function tiffOfSize(width, height, isFloat = false) {
    const pixels = isFloat
        ? Buffer.from(new Float32Array(width * height).fill(0.5).buffer)
        : Buffer.alloc(width * height, 200);
    // Each entry of the directory is a tag, a type (3 and 4 are whole numbers), a count and a value.
    const entries = [
        [256, 3, width],
        [257, 3, height],
        [258, 3, isFloat ? 32 : 8], // bits for each sample
        [259, 3, 1], // no compression
        [262, 3, 1], // grey, black is zero
        [273, 4, 8 + 2 + 10 * 12 + 4], // where the pixels start: after the header and this directory
        [277, 3, 1], // one sample for each pixel
        [278, 3, height], // all rows in one strip
        [279, 4, pixels.length],
        [339, 3, isFloat ? 3 : 1], // a floating-point number, or a whole one
    ];
    const directory = Buffer.alloc(2 + entries.length * 12 + 4);
    directory.writeUInt16LE(entries.length, 0);
    entries.forEach(([tag, type, value], index) => {
        directory.writeUInt16LE(tag, 2 + index * 12);
        directory.writeUInt16LE(type, 4 + index * 12);
        directory.writeUInt32LE(1, 6 + index * 12);
        directory.writeUInt32LE(value, 10 + index * 12);
    });
    return Buffer.concat([Buffer.from('II*\0\x08\0\0\0', 'latin1'), directory, pixels]);
}

/**
 * @param {Buffer} jpeg JPEG file with a colour profile
 * @param {Buffer} profile Colour profile to give it
 * @returns {Buffer} The JPEG with that profile in the place of its own
 */
function withProfile(jpeg, profile) {
    // A profile lies in a segment: a marker, the length of the rest, a name, two counters and the profile.
    const name = Buffer.from('ICC_PROFILE\0\x01\x01', 'latin1');
    const start = jpeg.indexOf(name) - 4;
    const end = start + 2 + jpeg.readUInt16BE(start + 2);
    const head = Buffer.from([0xff, 0xe2, 0, 0]);
    head.writeUInt16BE(2 + name.length + profile.length, 2);
    return Buffer.concat([jpeg.subarray(0, start), head, name, profile, jpeg.subarray(end)]);
}

/**
 * @param {number} width Width of the canvas
 * @param {number} height Height of the canvas
 * @param {number} left Where the frame lies on the canvas
 * @param {number} top Where the frame lies on the canvas
 * @returns {Promise<Buffer>} A GIF whose only frame is the 30×20 picture, opaque, on a canvas of that size
 */
async function gifOnCanvas(width, height, left, top) {
    const gif = await picture().gif().toBuffer();
    // A frame starts with 0x2c, then its position and its size.
    const frame = gif.indexOf(Buffer.from([0x2c, 0, 0, 0, 0, WIDTH, 0, HEIGHT, 0]));
    gif.writeUInt16LE(width, 6);
    gif.writeUInt16LE(height, 8);
    gif.writeUInt16LE(left, frame + 1);
    gif.writeUInt16LE(top, frame + 3);
    return gif;
}

describe('avatarToPng', () => {
    test.each([
        ['JPEG', () => picture().jpeg().toBuffer()],
        ['PNG', () => picture().png().toBuffer()],
        ['WebP', () => picture().webp().toBuffer()],
        ['GIF', () => picture().gif().toBuffer()],
        ['AVIF', () => picture().avif().toBuffer()],
        ['TIFF', () => picture().tiff().toBuffer()],
        [
            'BMP',
            async () =>
                BMP.encode({ data: Buffer.alloc(WIDTH * HEIGHT * 4, 0x80), width: WIDTH, height: HEIGHT, bitPP: 24 })
                    .data,
        ],
    ])('reads a %s and gives a PNG of the same size', async (_format, make) => {
        const avatar = await avatarToPng(await make());

        expect(await sharp(avatar).metadata()).toMatchObject({ format: 'png', width: WIDTH, height: HEIGHT });
    });

    test('gives the pixels of a lossless picture as they are, with its transparency', async () => {
        const source = await picture(4).png().toBuffer();

        expect(await decode(await avatarToPng(source))).toEqual(await decode(source));
    });

    test('reads the colours of a BMP, as an opaque picture', async () => {
        // bmp-ts takes its pixels as ABGR, and writes no transparency.
        const pixels = Buffer.from([40, 30, 20, 10, 80, 70, 60, 50]);
        const opaque = Buffer.from([10, 20, 30, 255, 50, 60, 70, 255]);

        for (const bitPP of [24, 32]) {
            const bmp = BMP.encode({ data: pixels, width: 2, height: 1, bitPP }).data;

            expect((await decode(await avatarToPng(bmp))).pixels).toEqual(opaque);
            // A resize weighs each pixel by its opacity.
            const resized = await avatarToPng(bmp, { x: 0, y: 0, width: 1, height: 1, want_resize: true });
            expect((await decode(resized)).pixels.subarray(0, 4)).toEqual(opaque.subarray(0, 4));
        }
    });

    test.each([
        ['an SVG', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>'), /unsupported/],
        ['a file that is not a picture', Buffer.from('not a picture'), /unsupported/],
        ['an empty file', Buffer.alloc(0), /empty/],
        ['a PNG of more than 16383 × 16383 pixels', pngOfSize(16384, 16384), /pixel limit/],
        ['a GIF of more than 100 megapixels', gifOfSize(10001, 10000), /pixel limit/],
        ['a BMP of more than 100 megapixels', bmpOfSize(10001, 10000), /100 megapixels/],
        ['a PNG that has none of its rows', pngOfSize(32, 32), /read error/],
    ])('refuses %s', async (_what, image, message) => {
        await expect(avatarToPng(image)).rejects.toThrow(message);
    });

    test('reads a GIF and a BMP of the size that the larger ones only give', async () => {
        expect(await sharp(await avatarToPng(gifOfSize(2, 2))).metadata()).toMatchObject({ width: 2, height: 2 });
        await expect(avatarToPng(bmpOfSize(1, 1))).resolves.toBeInstanceOf(Buffer);
    });

    test('reads a JPEG that is cut short as far as it goes', async () => {
        const whole = await picture().jpeg().toBuffer();

        const avatar = await avatarToPng(whole.subarray(0, whole.length - 40));

        expect(await sharp(avatar).metadata()).toMatchObject({ width: WIDTH, height: HEIGHT });
    });

    test('reads a GIF that is cut short as far as it goes, with all the pixels that are there', async () => {
        const orange = [237, 112, 42];
        // 64 × 64 orange pixels as sharp 0.35 writes them: in one block of picture data, with a transparent
        // colour that no pixel has. The file is kept here because what is read of a part of it depends on its
        // bytes.
        const whole = Buffer.from(
            'R0lGODlhQABAAIAAAExpce1wKiH5BAUAAAAALAAAAABAAEAAAAJFjI+py+0Po5y02ouz3rz7D4biSJbmiabqyrbuC8fyTNf2jef6zvf+' +
                'DwwKh8Si8YhMKpfMpvMJjUqn1Kr1is1qt9yuN1AAADs=',
            'base64',
        );
        /** @type {(pixels: Buffer) => number} */
        const count = (pixels) => pixels.filter((_, index) => index % 4 === 3 && pixels[index] === 255).length;

        // Without its last three bytes, the GIF still has every pixel, in a block that is not whole.
        const complete = await decode(await avatarToPng(whole.subarray(0, whole.length - 3)));
        const partial = await decode(await avatarToPng(whole.subarray(0, whole.length - 30)));

        expect(complete).toMatchObject({ width: 64, height: 64 });
        expect(count(complete.pixels)).toBe(64 * 64);
        expect([...complete.pixels.subarray(0, 3)]).toEqual(orange);
        // This is what jimp read of it.
        expect(count(partial.pixels)).toBe(1830);
        expect([...partial.pixels.subarray(0, 3)]).toEqual(orange);
    });

    test('refuses a TIFF that is cut short', async () => {
        const whole = tiffOfSize(64, 64);
        expect((await decode(await avatarToPng(whole))).pixels.every((value) => value === 200)).toBe(true);

        await expect(avatarToPng(whole.subarray(0, whole.length - 2000))).rejects.toThrow(/Read error/);
    });

    test('refuses a TIFF whose pixels are floating-point numbers, or have more channels than a picture has', async () => {
        // Stored as they are read, the first would be black and the others, once resized, transparent.
        /** @type {(extra: 1 | 2) => Promise<Buffer>} An RGBA picture with more channels */
        const withExtraChannels = (extra) =>
            sharp(Buffer.alloc(8 * 8 * 4, 200), { raw: { width: 8, height: 8, channels: 4 } })
                .joinChannel(Buffer.alloc(8 * 8 * extra), { raw: { width: 8, height: 8, channels: extra } })
                .tiff({ compression: 'none' })
                .toBuffer();
        const fiveChannels = await withExtraChannels(1);
        const sixChannels = await withExtraChannels(2);
        expect(await sharp(fiveChannels).metadata()).toMatchObject({ format: 'tiff', space: 'srgb', channels: 5 });
        expect(await sharp(tiffOfSize(8, 8, true)).metadata()).toMatchObject({ format: 'tiff', depth: 'float' });

        await expect(avatarToPng(fiveChannels)).rejects.toThrow(/samples that are not supported/);
        await expect(avatarToPng(sixChannels)).rejects.toThrow(/channel limit/);
        await expect(avatarToPng(tiffOfSize(8, 8, true))).rejects.toThrow(/samples that are not supported/);
    });

    test('reads a TIFF in CMYK colours with transparency, unless its samples have 16 bits', async () => {
        /**
         * @param {Uint8Array | Uint16Array} inks Cyan, magenta, yellow and black of 8 × 8 pixels
         * @returns {Promise<Buffer>} A TIFF of those, with a fifth channel that is the transparency
         */
        const cmykWithTransparency = (inks) =>
            sharp(inks, { raw: { width: 8, height: 8, channels: 4 } })
                .joinChannel(Buffer.alloc(8 * 8, 128), { raw: { width: 8, height: 8, channels: 1 } })
                .toColourspace('cmyk')
                .tiff({ compression: 'none' })
                .toBuffer();
        // The four inks at zero are white.
        const cmyk = await cmykWithTransparency(new Uint8Array(8 * 8 * 4));
        const deep = await cmykWithTransparency(new Uint16Array(8 * 8 * 4));
        expect(await sharp(cmyk).metadata()).toMatchObject({ space: 'cmyk', channels: 5, depth: 'uchar' });
        expect(await sharp(deep).metadata()).toMatchObject({ space: 'cmyk', channels: 5, depth: 'ushort' });

        const avatar = await decode(await avatarToPng(cmyk));

        expect([...avatar.pixels.subarray(0, 4)]).toEqual([255, 255, 255, 128]);
        // The library would store this one opaque.
        await expect(avatarToPng(deep)).rejects.toThrow(/samples that are not supported/);
    });

    test('refuses a PNG whose picture data is cut short, and reads one that only lacks its end', async () => {
        const whole = await picture().png().toBuffer();

        // The last 12 bytes of a PNG are the chunk that ends it.
        const avatar = await avatarToPng(whole.subarray(0, whole.length - 12));

        expect(await sharp(avatar).metadata()).toMatchObject({ width: WIDTH, height: HEIGHT });
        await expect(avatarToPng(whole.subarray(0, whole.length - 60))).rejects.toThrow();
    });

    test('reads the first frame of an animation', async () => {
        const frames = Buffer.concat([Buffer.alloc(4 * 4 * 3, 200), Buffer.alloc(4 * 4 * 3, 20)]);
        const animation = await sharp(frames, { raw: { width: 4, height: 8, channels: 3, pageHeight: 4 } })
            .webp({ lossless: true })
            .toBuffer();
        expect((await sharp(animation).metadata()).pages).toBe(2);

        const avatar = await decode(await avatarToPng(animation));

        expect(avatar).toMatchObject({ width: 4, height: 4 });
        expect(avatar.pixels.subarray(0, 3)).toEqual(Buffer.from([200, 200, 200]));
    });

    test('reads the still picture of an animated AVIF, and leaves the file as it is', async () => {
        // Two frames of 64 × 96 pixels, made with FFmpeg. sharp alone refuses the file.
        const animation = fs.readFileSync(new URL('../fixtures/pictures/animated.avif', import.meta.url));
        await expect(sharp(animation).metadata()).rejects.toThrow(/unsupported/);
        const copy = Buffer.from(animation);

        const avatar = await avatarToPng(animation);

        expect(await sharp(avatar).metadata()).toMatchObject({ width: 64, height: 96 });
        expect(animation).toEqual(copy);
    });

    describe('for a GIF whose first frame does not fill its canvas', () => {
        test.each([
            ['a canvas of 100 × 80', 100, 80],
            // libvips takes a canvas of 640 × 480 for a mistake of the file, and makes it as small as the frames.
            ['a canvas of 640 × 480', 640, 480],
        ])('puts the frame on %s, with nothing around it', async (_what, width, height) => {
            const [left, top] = [40, 30];

            const avatar = await decode(await avatarToPng(await gifOnCanvas(width, height, left, top)));

            expect(avatar).toMatchObject({ width, height, channels: 4 });
            /** @type {(x: number, y: number) => number} */
            const alpha = (x, y) => avatar.pixels[(y * width + x) * 4 + 3];
            const around = [alpha(0, 0), alpha(left - 1, top), alpha(left, top - 1), alpha(left + WIDTH, top)];
            expect([...around, alpha(left, top + HEIGHT), alpha(width - 1, height - 1)]).toEqual(Array(6).fill(0));
            expect([alpha(left, top), alpha(left + WIDTH - 1, top + HEIGHT - 1)]).toEqual([255, 255]);
        });

        test('gives the same pixels as for the frame alone', async () => {
            const alone = await decode(await avatarToPng(await picture().gif().toBuffer()));

            const avatar = await avatarToPng(await gifOnCanvas(100, 80, 40, 30), {
                x: 40,
                y: 30,
                width: WIDTH,
                height: HEIGHT,
            });

            expect((await decode(await sharp(avatar).removeAlpha().png().toBuffer())).pixels).toEqual(alone.pixels);
        });

        test('makes the canvas larger for a frame that reaches beyond it', async () => {
            const avatar = await avatarToPng(await gifOnCanvas(35, 25, 10, 10));

            expect(await sharp(avatar).metadata()).toMatchObject({ width: 10 + WIDTH, height: 10 + HEIGHT });
        });

        test('refuses a canvas of more than 100 megapixels', async () => {
            await expect(avatarToPng(await gifOnCanvas(10001, 10000, 0, 0))).rejects.toThrow(/pixel limit/);
        });

        describe('when the frame has no pixels', () => {
            /** A GIF with a canvas of 10 × 8 and a frame of no width at (2, 2). */
            const empty = gifOfSize(10, 8);
            empty.set([2, 0, 2, 0, 0, 0, 5, 0], 14);

            test('gives an empty canvas', async () => {
                const avatar = await decode(await avatarToPng(empty));

                expect(avatar).toMatchObject({ width: 10, height: 8, channels: 4 });
                expect(avatar.pixels.every((value) => value === 0)).toBe(true);
            });

            test.each([
                ['ends after the place of the frame', empty.subarray(0, 23)],
                ['does not start as a GIF does', Buffer.concat([Buffer.from('GIF8xx'), empty.subarray(6)])],
                ['has a canvas without pixels too', gifOfSize(0, 0)],
            ])('refuses a file that %s', async (_what, file) => {
                await expect(avatarToPng(file)).rejects.toThrow();
            });
        });
    });

    describe('turns a picture as browsers do', () => {
        // Orientation 6 asks for a quarter turn, which swaps the width and the height.
        test.each([
            ['a JPEG', 'jpeg', [HEIGHT, WIDTH]],
            ['a PNG', 'png', [HEIGHT, WIDTH]],
            ['no WebP', 'webp', [WIDTH, HEIGHT]],
        ])('%s by its EXIF data', async (_what, format, size) => {
            const source = await picture()
                .withMetadata({ orientation: 6 })
                .toFormat(/** @type {'jpeg'|'png'|'webp'} */ (format))
                .toBuffer();
            expect((await sharp(source).metadata()).orientation).toBe(6);

            const avatar = await sharp(await avatarToPng(source)).metadata();

            expect([avatar.width, avatar.height]).toEqual(size);
            expect(avatar.orientation).toBeUndefined();
        });

        test('and crops it as it is shown', async () => {
            const upright = picture().rotate(90);
            const source = await picture().withMetadata({ orientation: 6 }).png().toBuffer();
            const crop = { x: 2, y: 3, width: 10, height: 15 };

            const avatar = await avatarToPng(source, crop);

            const expected = await upright.extract({ left: 2, top: 3, width: 10, height: 15 }).png().toBuffer();
            expect(await decode(avatar)).toEqual(await decode(expected));
        });
    });

    describe('with a crop', () => {
        /** @type {Promise<Buffer>} */
        const source = picture().png().toBuffer();

        test('gives the pixels of the picture, with the crop rounded to whole pixels', async () => {
            const avatar = await avatarToPng(await source, { x: 3.4, y: 2.6, width: 10.4, height: 8.5 });

            const expected = await picture().extract({ left: 3, top: 3, width: 10, height: 9 }).png().toBuffer();
            expect(await decode(avatar)).toEqual(await decode(expected));
        });

        test('gives the standard avatar size when asked to resize', async () => {
            const avatar = await avatarToPng(await source, { x: 0, y: 0, width: 10, height: 15, want_resize: true });

            expect(await sharp(avatar).metadata()).toMatchObject({ width: 512, height: 768 });
        });

        test('enlarges a crop that reaches outside the picture to the size that was asked for', async () => {
            const avatar = await avatarToPng(await source, { x: -10, y: -10, width: 50, height: 40 });

            expect(await sharp(avatar).metadata()).toMatchObject({ width: 50, height: 40 });
        });

        test.each([
            ['lies outside the picture', { x: 100, y: 0, width: 10, height: 10 }],
            ['is empty', { x: 0, y: 0, width: 0, height: 10 }],
            ['is not a number', { x: 0, y: 0, width: Number.NaN, height: 10 }],
            ['is endless', { x: 0, y: 0, width: Infinity, height: 10, want_resize: true }],
            ['asks for more than 16383 × 16383 pixels', { x: 0, y: 0, width: 20000, height: 20000 }],
        ])('refuses one that %s', async (_what, crop) => {
            await expect(source.then((image) => avatarToPng(image, crop))).rejects.toThrow();
        });

        test.each([
            ['with a text for a number', { x: '0', y: '0', width: '10', height: '10' }],
            ['that is not an object', 'crop'],
            ['that is nothing', null],
        ])('leaves the picture whole for a crop %s', async (_what, crop) => {
            const avatar = await avatarToPng(await source, crop);

            expect(await sharp(avatar).metadata()).toMatchObject({ width: WIDTH, height: HEIGHT });
        });
    });

    describe('for the colour profile', () => {
        test('keeps one for RGB pixels, and the pixel values with it', async () => {
            const source = await picture().withIccProfile('p3').png().toBuffer();

            const avatar = await avatarToPng(source);

            expect((await sharp(avatar).metadata()).icc?.toString('latin1', 16, 20)).toBe('RGB ');
            expect(await decode(avatar)).toEqual(await decode(source));
        });

        test.each([
            ['says it is longer than it is', 0, 4],
            ['says it is shorter than it is', 0, -4],
            // A profile of version 4 has a length that is a multiple of four.
            ['has a length that its version does not allow', 1, 1],
        ])('drops one that %s, and stores the picture', async (_what, added, declared) => {
            const source = await picture().withIccProfile('p3').jpeg().toBuffer();
            const profile = /** @type {Buffer} */ ((await sharp(source).metadata()).icc);
            const changed = Buffer.concat([profile, Buffer.alloc(added)]);
            // A profile starts with its length.
            changed.writeUInt32BE(profile.length + declared, 0);

            const avatar = await sharp(await avatarToPng(withProfile(source, changed))).metadata();

            expect(avatar).toMatchObject({ width: WIDTH, height: HEIGHT });
            expect(avatar.icc).toBeUndefined();
        });

        test('converts a CMYK picture to sRGB, and drops its profile', async () => {
            const source = await picture().toColourspace('cmyk').withIccProfile('cmyk').jpeg().toBuffer();
            expect(await sharp(source).metadata()).toMatchObject({ space: 'cmyk', channels: 4 });

            const avatar = await sharp(await avatarToPng(source)).metadata();

            expect(avatar).toMatchObject({ space: 'srgb', channels: 3 });
            expect(avatar.icc).toBeUndefined();
        });
    });

    test('keeps the resolution, and nothing else of what the file said about the picture', async () => {
        const source = await picture()
            .withMetadata({ density: 300 })
            .withExifMerge({ IFD0: { Copyright: 'someone' }, IFD3: { GPSLatitudeRef: 'N' } })
            .jpeg()
            .toBuffer();
        expect(await sharp(source).metadata()).toMatchObject({ density: 300, exif: expect.any(Buffer) });

        const avatar = await sharp(await avatarToPng(source)).metadata();

        expect(avatar.density).toBe(300);
        expect(avatar.exif).toBeUndefined();
        expect(avatar.xmp).toBeUndefined();
    });
});

describe('checkImages', () => {
    test('says which image library runs', async () => {
        expect(await checkImages()).toMatch(/^sharp \d+\.\d+\.\d+, libvips \d+\.\d+\.\d+/);
    });
});
