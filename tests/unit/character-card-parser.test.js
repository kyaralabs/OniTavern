/**
 * Checks how a card is written into a PNG, and which PNGs count as encoded by the server: a save does not encode
 * those again.
 */
import zlib from 'node:zlib';
import { describe, expect, test } from 'vitest';
import extract from 'png-chunks-extract';
import PNGtext from 'png-chunk-text';

import { read, write, writeIfServerEncoded } from '../../src/character-card-parser.js';
import encode from '../../src/png/encode.js';

/** @typedef {{ name: string, data: Uint8Array }} Chunk */

const CARD = JSON.stringify({ name: 'Wren', spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'Wren' } });

/**
 * @param {object} [options] What the header says
 * @param {number} [options.depth] Bit depth
 * @param {number} [options.colorType] Colour type: 6 is RGBA, 2 is RGB
 * @param {number} [options.filter] Filter method
 * @param {number} [options.interlace] Interlace method
 * @param {number} [options.width] Width
 * @param {number} [options.height] Height
 * @returns {Chunk} Header of a picture, of 1×1 pixel unless said otherwise
 */
const header = ({ depth = 8, colorType = 6, filter = 0, interlace = 0, width = 1, height = 1 } = {}) => {
    const data = Buffer.from([0, 0, 0, 0, 0, 0, 0, height, depth, colorType, 0, filter, interlace]);
    data.writeUInt32BE(width);
    return { name: 'IHDR', data };
};

/** The one row of the picture: its filter byte and one RGBA pixel. */
const ROW = Buffer.from([0, 10, 20, 30, 255]);

/**
 * @param {Uint8Array} data Compressed rows
 * @returns {Chunk} Picture data chunk
 */
const picture = (data) => ({ name: 'IDAT', data });

const pixels = picture(zlib.deflateSync(ROW));

/** @type {Chunk} The same row, with the checksum that ends the compressed data changed. */
const damagedPixels = picture(Buffer.from(pixels.data).fill(0, pixels.data.length - 4));

/** @type {Chunk} */
const end = { name: 'IEND', data: Buffer.alloc(0) };

/**
 * @param {string} colorSpace Colour space of the profile, such as 'RGB ' or 'GRAY'
 * @param {object} [options] What else the chunk holds
 * @param {string} [options.name] Name of the profile. The image library writes 'ICC Profile'.
 * @param {string} [options.more] Bytes that follow the compressed profile
 * @param {number} [options.length] Length of the profile, which is only a header unless it is longer
 * @param {number} [options.level] How much the profile is compressed. With 0, the chunk is as long as the profile.
 * @returns {Chunk} Colour profile chunk
 */
const profile = (colorSpace, { name = 'ICC Profile', more = '', length = 128, level } = {}) => {
    const icc = Buffer.alloc(length);
    icc.write(colorSpace, 16, 'latin1');
    icc.write('acsp', 36, 'latin1');
    const compressed = zlib.deflateSync(icc, { level });
    return { name: 'iCCP', data: Buffer.concat([Buffer.from(`${name}\0\0`, 'latin1'), compressed, Buffer.from(more)]) };
};

/**
 * @param {string} keyword Keyword of the chunk
 * @param {string} card Card data
 * @returns {Chunk} Card chunk
 */
const card = (keyword, card) => PNGtext.encode(keyword, Buffer.from(card, 'utf8').toString('base64'));

/**
 * @param {Chunk[]} chunks PNG chunks
 * @returns {Buffer} PNG file
 */
const png = (chunks) => Buffer.from(encode(chunks));

/**
 * @param {Buffer} image PNG file
 * @returns {string[]} Names of its chunks, with the keyword of a text chunk
 */
const names = (image) =>
    extract(new Uint8Array(image)).map((chunk) =>
        chunk.name === 'tEXt' ? `tEXt:${PNGtext.decode(chunk.data).keyword}` : chunk.name,
    );

describe('write', () => {
    test('replaces the card, whatever the case of its keyword, and keeps every other chunk', () => {
        const comment = PNGtext.encode('Comment', 'kept');
        const image = png([header(), card('Chara', '{"name":"Old"}'), comment, pixels, card('CCV3', '{}'), end]);

        const saved = write(image, CARD);

        expect(names(saved)).toEqual(['IHDR', 'tEXt:Comment', 'IDAT', 'tEXt:chara', 'tEXt:ccv3', 'IEND']);
        expect(JSON.parse(read(saved))).toMatchObject({ name: 'Wren', spec: 'chara_card_v3' });
    });

    test('refuses a text with a zero byte in it', () => {
        const image = png([header(), { name: 'tEXt', data: Buffer.from('Comment\0one\0two') }, pixels, end]);

        expect(() => write(image, CARD)).toThrow('Invalid NULL character');
    });

    test('refuses a file that is not a PNG', () => {
        expect(() => write(Buffer.from('not a PNG'), CARD)).toThrow();
    });
});

describe('writeIfServerEncoded', () => {
    test.each([
        ['with nothing but the header, the picture data and the card', [header(), pixels, card('chara', '{}'), end]],
        ['with an RGB colour profile after the header', [header(), profile('RGB '), pixels, end]],
        [
            'with its picture data in several chunks',
            [header(), picture(pixels.data.subarray(0, 5)), picture(pixels.data.subarray(5)), card('ccv3', '{}'), end],
        ],
    ])('writes the card into an 8-bit RGBA picture %s', (_what, chunks) => {
        const saved = writeIfServerEncoded(png(chunks), CARD);

        expect(saved && JSON.parse(read(saved))).toMatchObject({ name: 'Wren' });
        // The picture chunks are the same in and out: nothing was encoded again.
        const kept = (/** @type {Buffer} */ image) =>
            extract(new Uint8Array(image)).filter((chunk) => chunk.name !== 'tEXt');
        expect(saved && kept(saved)).toEqual(kept(png(chunks)));
    });

    test.each([
        ['RGB pixels', [header({ colorType: 2 }), pixels, end]],
        ['a palette', [header({ colorType: 3 }), { name: 'PLTE', data: Buffer.alloc(3) }, pixels, end]],
        ['16 bits a sample', [header({ depth: 16 }), pixels, end]],
        ['interlaced rows', [header({ interlace: 1 }), pixels, end]],
        ['another filter method', [header({ filter: 1 }), pixels, end]],
        ['a pixel size', [header(), { name: 'pHYs', data: Buffer.alloc(9) }, pixels, end]],
        ['a gamma', [header(), { name: 'gAMA', data: Buffer.alloc(4) }, pixels, end]],
        ['EXIF data', [header(), { name: 'eXIf', data: Buffer.from('MM\0*') }, pixels, end]],
        ['a text that is not a card', [header(), PNGtext.encode('parameters', 'a prompt'), pixels, end]],
        ['an animation', [header(), { name: 'acTL', data: Buffer.alloc(8) }, pixels, end]],
        ['a grey colour profile', [header(), profile('GRAY'), pixels, end]],
        ['two colour profiles', [header(), profile('RGB '), profile('RGB '), pixels, end]],
        ['a colour profile under another name', [header(), profile('RGB ', { name: 'Display P3' }), pixels, end]],
        ['bytes after its colour profile', [header(), profile('RGB ', { more: 'more' }), pixels, end]],
        [
            'a colour profile that does not follow the header',
            [header(), card('chara', '{}'), profile('RGB '), pixels, end],
        ],
        // The image library reads each of these and writes sound picture data: skipping it would keep the damage.
        ['picture data with a wrong checksum', [header(), damagedPixels, end]],
        ['picture data that is cut short', [header(), picture(pixels.data.subarray(0, -1)), end]],
        ['a row too many', [header(), picture(zlib.deflateSync(Buffer.concat([ROW, ROW]))), end]],
        ['no row', [header(), picture(zlib.deflateSync(Buffer.alloc(0))), end]],
        ['bytes after its picture data', [header(), pixels, picture(Buffer.from('more')), end]],
        ['its picture data twice', [header(), pixels, pixels, end]],
        ['no picture data', [header(), end]],
        // The image library refuses some of these, and then the save keeps the file whole: it must be the file as
        // it is at that moment, not as it was when the save began.
        [
            'a row whose filter does not exist',
            [header(), picture(zlib.deflateSync(Buffer.from(ROW).fill(5, 0, 1))), end],
        ],
        [
            'a colour profile chunk of more than a megabyte',
            [header(), profile('RGB ', { length: 1024 * 1024, level: 0 }), pixels, end],
        ],
        ['a colour profile of more than 8 megabytes', [header(), profile('RGB ', { length: 8_000_001 }), pixels, end]],
        [
            'a row of more than 64 MiB',
            [
                header({ width: 16 * 1024 * 1024 + 1 }),
                picture(zlib.deflateSync(Buffer.alloc(64 * 1024 * 1024 + 5), { level: 1 })),
                end,
            ],
        ],
        ['no width', [header({ width: 0 }), picture(zlib.deflateSync(Buffer.alloc(1))), end]],
        ['no height', [header({ height: 0 }), picture(zlib.deflateSync(Buffer.alloc(0))), end]],
        ['its card before its picture data', [header(), card('chara', '{}'), pixels, end]],
        [
            'its card between its picture data',
            [header(), picture(pixels.data.subarray(0, 5)), card('chara', '{}'), picture(pixels.data.subarray(5)), end],
        ],
        ['data in the chunk that ends it', [header(), pixels, { name: 'IEND', data: Buffer.from('more') }]],
        // The image library drops such a card, and a save of a file that it refuses fails on it.
        [
            'a card that has a zero byte in its text',
            [header(), pixels, { name: 'tEXt', data: Buffer.from('chara\0one\0two') }, end],
        ],
    ])('leaves a picture with %s to the image library', (_what, chunks) => {
        expect(writeIfServerEncoded(png(chunks), CARD)).toBeUndefined();
    });

    const sound = png([header(), pixels, end]);
    /** A text chunk that says it holds 32 MiB, and holds two bytes. */
    const cutShort = Buffer.concat([sound.subarray(0, -12), Buffer.from([2, 0, 0, 0]), Buffer.from('tEXtab')]);

    test.each([
        ['is not a PNG', Buffer.from('not a PNG')],
        ['is empty', Buffer.alloc(0)],
        ['has a chunk with a wrong checksum', Buffer.from(sound).fill(0, 29, 33)],
        ['has a chunk that is cut short', cutShort],
        ['has no end', sound.subarray(0, -12)],
    ])('leaves a file that %s to the image library', (_what, image) => {
        expect(writeIfServerEncoded(image, CARD)).toBeUndefined();
    });

    test('drops what follows the end of the PNG, as encoding it again does', () => {
        const saved = writeIfServerEncoded(Buffer.concat([sound, Buffer.from('more')]), CARD);

        expect(saved).toEqual(writeIfServerEncoded(sound, CARD));
        expect(saved?.subarray(-12, -4).toString('latin1')).toBe('\0\0\0\0IEND');
    });
});
