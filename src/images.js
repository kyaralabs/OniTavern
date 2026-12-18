/**
 * The pictures that the server decodes and encodes with sharp (libvips) go through this module. It takes and
 * gives Buffers, and it holds the rules: which formats are read, how large a picture can be, how a damaged
 * picture is treated and what a stored picture keeps.
 */
import { Buffer } from 'node:buffer';

import sharp from 'sharp';
import * as BMP from 'bmp-ts';

import { AVATAR_HEIGHT, AVATAR_WIDTH } from './constants.js';

/** The most pixels a picture can have: 16383 × 16383, which is also the limit of sharp itself. */
const MAX_PIXELS = 16383 * 16383;

/** How a PNG is written: fast, and not much larger than with more effort. */
const PNG_OPTIONS = { compressionLevel: 3, adaptiveFiltering: true };

/** The most pixels a GIF can have. A GIF of a few bytes can declare any size, and it is decoded whole. */
const MAX_GIF_PIXELS = 100_000_000;

/** The empty block that ends the picture data of a GIF frame, and the byte that ends the file. */
const GIF_END = Buffer.from([0x00, 0x3b]);

const TRANSPARENT = { r: 0, g: 0, b: 0, alpha: 0 };

/** The numbers that a sample of a pixel can be: whole and without a sign, of 8 or 16 bits once read. */
const SAMPLE_FORMATS = ['uchar', 'ushort'];

/**
 * The kinds of colours that a picture can have, of 8 or 16 bits, and how many channels each kind has without
 * transparency. A picture can have one channel more, which is its transparency.
 */
const COLOUR_CHANNELS = new Map([
    ['srgb', 3],
    ['rgb16', 3],
    ['b-w', 1],
    ['grey16', 1],
    ['cmyk', 4],
]);

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** The formats libvips may read. What else it knows, such as SVG, is refused. */
const LOADERS = ['Jpeg', 'Png', 'Webp', 'Nsgif', 'Heif', 'Tiff'];

sharp.block({ operation: ['VipsForeignLoad'] });
sharp.unblock({
    operation: LOADERS.flatMap((format) => [`VipsForeignLoad${format}Buffer`, `VipsForeignLoad${format}File`]),
});
// A cache of opened files only costs memory here. One thread for each picture leaves the other cores to the
// requests that come at the same time.
sharp.cache(false);
sharp.concurrency(1);

/**
 * @typedef {object} Crop
 * @property {number} x X-coordinate
 * @property {number} y Y-coordinate
 * @property {number} width Width
 * @property {number} height Height
 * @property {boolean} [want_resize] Resize the picture to the standard avatar size
 */

/**
 * Reads a BMP, which libvips cannot. The decoder refuses one of more than 100 megapixels, and one whose file is
 * too short for the size it declares.
 * @param {Buffer} buffer BMP file
 * @returns {import('sharp').Sharp} Sharp instance
 */
function openBmp(buffer) {
    const { data, width, height, bitPP } = BMP.decode(buffer, { toRGBA: true });
    // The alpha only means something at 16 and 32 bits per pixel. At another depth it is zero, and the picture
    // is opaque.
    if (bitPP !== 16 && bitPP !== 32) {
        for (let alpha = 3; alpha < data.length; alpha += 4) {
            data[alpha] = 0xff;
        }
    }

    return sharp(data, { raw: { width, height, channels: 4 } });
}

/**
 * @param {number} flags The byte of a GIF that says whether a colour table follows, and how large it is
 * @returns {number} The length of that colour table
 */
const gifColourTableLength = (flags) => (flags & 0x80 ? 3 << ((flags & 0x07) + 1) : 0);

/**
 * @param {Buffer} buffer GIF file
 * @returns {number} Where the first frame starts in the file: with ten bytes that give its position, its size
 * and its flags. -1 when the file ends before them.
 */
function findGifFrame(buffer) {
    // After the header comes the global colour table, if there is one, then the extensions that precede the
    // first frame. An extension is a label and a list of blocks that ends with an empty one.
    let at = 13 + gifColourTableLength(buffer[10]);
    while (buffer[at] === 0x21) {
        at += 2;
        while (buffer[at]) {
            at += 1 + buffer[at];
        }
        at += 1;
    }

    return buffer[at] === 0x2c && at + 10 <= buffer.length ? at : -1;
}

/**
 * Ends a GIF that is cut short inside its first frame, so that the frame is read as far as it goes. libvips
 * drops the last block of a frame when the block is not whole, and that can be all of a small picture.
 * @param {Buffer} buffer GIF file
 * @param {number} frame Where its first frame starts
 * @returns {Buffer} The file, or a copy that ends where the frame is cut
 */
function endGifFrame(buffer, frame) {
    // The picture data comes after a colour table of the frame, if there is one, and a byte for the size of its
    // codes. It is a list of blocks, each a length and that many bytes, that ends with an empty one.
    let block = frame + 10 + gifColourTableLength(buffer[frame + 9]) + 1;
    while (buffer[block] && block + 1 + buffer[block] <= buffer.length) {
        block += 1 + buffer[block];
    }
    if (block > buffer.length || buffer[block] === 0) {
        return buffer;
    }

    // The block that is cut gets the length of what is there, then come the empty block and the end of the file.
    const rest = buffer.subarray(block + 1);
    return Buffer.concat([buffer.subarray(0, block), Buffer.from(rest.length ? [rest.length] : []), rest, GIF_END]);
}

/**
 * Reads the first frame of a GIF.
 *
 * When that frame does not fill the canvas of the GIF, libvips can give another picture than a browser shows:
 * black where the frame does not reach, or a canvas that is only as large as the frames. So such a frame is put
 * on the canvas here, with nothing around it.
 * @param {Buffer} buffer GIF file
 * @returns {Promise<import('sharp').Sharp>} Sharp instance
 */
async function openGif(buffer) {
    if (!/^GIF8[79]a/.test(buffer.toString('latin1', 0, 6))) {
        throw new Error('Input buffer contains unsupported image format');
    }

    const frame = findGifFrame(buffer);
    const file = frame === -1 ? buffer : endGifFrame(buffer, frame);
    const image = sharp(file, { failOn: 'none', limitInputPixels: MAX_GIF_PIXELS });
    if (frame === -1) {
        return image;
    }

    const [left, top] = [buffer.readUInt16LE(frame + 1), buffer.readUInt16LE(frame + 3)];
    const [right, bottom] = [left + buffer.readUInt16LE(frame + 5), top + buffer.readUInt16LE(frame + 7)];
    // A first frame that reaches beyond the canvas makes the canvas larger, for libvips too.
    const width = Math.max(buffer.readUInt16LE(6), right);
    const height = Math.max(buffer.readUInt16LE(8), bottom);
    if (width * height > MAX_GIF_PIXELS) {
        throw new Error('Input image exceeds pixel limit');
    }
    if (right === left || bottom === top) {
        // A frame without pixels leaves the canvas empty. Reading the header refuses a file that is not a GIF.
        await image.metadata();
        return sharp({ create: { width, height, channels: 4, background: TRANSPARENT } });
    }
    if (left === 0 && top === 0 && right === width && bottom === height) {
        return image;
    }

    const data = await image
        .ensureAlpha()
        .extract({ left, top, width: right - left, height: bottom - top })
        .extend({ left, top, right: width - right, bottom: height - bottom, background: TRANSPARENT })
        .raw()
        .toBuffer();
    return sharp(data, { raw: { width, height, channels: 4 } });
}

/**
 * Opens a picture. Of an animation, a still picture is read: the first frame, or for a PNG and an AVIF the
 * picture that the file holds for the programs that do not play animations.
 *
 * A JPEG or a GIF that is cut short is read as far as it goes, as it is in a browser. A picture in another
 * format is refused when a part of what is stored of it is missing or does not decompress, because that part
 * would be stored blank. So is a picture with more channels than its colours and one transparency, with samples
 * that are not whole numbers of up to 16 bits, in colours that are not RGB, grey or CMYK, or with a transparency
 * that the library does not read: only a TIFF can be one of those.
 *
 * A JPEG and a PNG are turned the way their EXIF data asks, and an AVIF the way the file itself asks, as
 * browsers do. So a picture is stored as it was shown, and a crop that was drawn in a browser falls on the same
 * pixels here.
 * @param {Buffer} buffer Picture file
 * @returns {Promise<{ image: import('sharp').Sharp, width: number, height: number, hasRgbProfile: boolean,
 * hasTransparency: boolean, isConverted: boolean, narrowSpace?: 'srgb'|'b-w' }>} Sharp instance, with the size of
 * the picture once turned, whether it has RGB pixels with a colour profile for them, whether it has a transparency
 * channel, whether its colours are converted to be shown, because they are CMYK or come with a colour profile, and
 * for a picture of 16 bits with a colour profile, the colours of 8 bits to bring it to before it is converted
 */
async function open(buffer) {
    const signature = buffer.toString('latin1', 0, 12);
    // libvips reads an AVIF by its first brand, and does not know the brand of an animation. An animated AVIF
    // holds a still picture too, so it is read as the still picture that it also is.
    if (signature.slice(4) === 'ftypavis') {
        buffer = Buffer.from(buffer);
        buffer.write('avif', 8, 'latin1');
    }

    // A PNG is read when only its end or a checksum is wrong, which the strictest level refuses.
    const failOn = signature.startsWith('\xff\xd8') ? 'none' : signature.startsWith('\x89PNG') ? 'truncated' : 'error';
    const image = signature.startsWith('BM')
        ? openBmp(buffer)
        : signature.startsWith('GIF8')
          ? await openGif(buffer)
          : sharp(buffer, { failOn, limitInputPixels: MAX_PIXELS });
    const metadata = await image.metadata();
    // A TIFF can hold more for each pixel than a colour and its transparency, numbers that are not whole, and
    // colours of other kinds. The library does not make of those the picture that other programs show. Nor does
    // it read the transparency of a TIFF with less than 8 bits for a sample, or of CMYK colours of 16 bits.
    const extraChannels = metadata.channels - (COLOUR_CHANNELS.get(metadata.space) ?? NaN);
    const isCoarseTiff = metadata.format === 'tiff' && (metadata.bitsPerSample ?? 8) < 8;
    const isDeepCmyk = metadata.space === 'cmyk' && metadata.depth === 'ushort';
    const isStorable =
        (extraChannels === 0 || extraChannels === 1) &&
        SAMPLE_FORMATS.includes(metadata.depth) &&
        !(metadata.hasAlpha && (isCoarseTiff || isDeepCmyk));
    if (!isStorable) {
        throw new Error('Input image has samples that are not supported');
    }

    const isTurned = ['jpeg', 'png'].includes(metadata.format);
    if (isTurned) {
        image.autoOrient();
    }

    const { width, height } = (isTurned && metadata.autoOrient) || metadata;
    // A profile for RGB pixels says nothing true of grey or CMYK pixels, which are converted.
    const isRgb = ['srgb', 'rgb16'].includes(metadata.space);
    const hasRgbProfile = isRgb && metadata.icc?.toString('latin1', 16, 20) === 'RGB ';
    return {
        image,
        width,
        height,
        hasRgbProfile,
        hasTransparency: metadata.hasAlpha,
        isConverted: metadata.space === 'cmyk' || Boolean(metadata.icc),
        narrowSpace: metadata.icc ? NARROW_SPACES[metadata.space] : undefined,
    };
}

/**
 * @param {any} crop What a request gave as a crop
 * @returns {crop is Crop} Whether it is a crop
 */
function isCrop(crop) {
    return (
        typeof crop === 'object' &&
        crop !== null &&
        ['x', 'y', 'width', 'height'].every((key) => typeof crop[key] === 'number')
    );
}

/**
 * Encodes a picture as the PNG that is stored for an avatar, cropped and resized as asked. The PNG keeps the
 * colour profile of RGB pixels, and the resolution (the dots per inch) that a JPEG, a PNG or a TIFF says. It
 * keeps nothing else of what the file said about the picture.
 * @param {Buffer} buffer Picture file
 * @param {unknown} [crop] Crop to apply. Without one, the picture keeps its size.
 * @returns {Promise<Buffer>} PNG file
 */
export async function avatarToPng(buffer, crop) {
    const { image, width, height, hasRgbProfile } = await open(buffer);

    if (isCrop(crop)) {
        // The part of the crop that lies inside the picture, in whole pixels.
        const left = Math.min(Math.max(Math.round(crop.x), 0), width);
        const top = Math.min(Math.max(Math.round(crop.y), 0), height);
        const right = Math.min(Math.max(Math.round(crop.x) + Math.round(crop.width), left), width);
        const bottom = Math.min(Math.max(Math.round(crop.y) + Math.round(crop.height), top), height);
        const isBounded = [crop.x, crop.y, crop.width, crop.height].every(Number.isFinite);
        if (!(isBounded && right > left && bottom > top)) {
            throw new Error('The crop region does not overlap the image');
        }

        // The result has the size that was asked for, so a crop that reaches outside the picture is enlarged.
        const outputWidth = crop.want_resize ? AVATAR_WIDTH : Math.round(crop.width);
        const outputHeight = crop.want_resize ? AVATAR_HEIGHT : Math.round(crop.height);
        if (outputWidth * outputHeight > MAX_PIXELS) {
            throw new Error('Output image exceeds pixel limit');
        }

        image
            .extract({ left, top, width: right - left, height: bottom - top })
            .resize(outputWidth, outputHeight, { fit: 'cover' });
    }

    // With its profile kept, a picture keeps its pixel values. Without, they are converted to sRGB, which is right
    // for a profile that is not for RGB pixels: a PNG cannot hold those.
    if (hasRgbProfile) {
        try {
            return await image.clone().keepIccProfile().png(PNG_OPTIONS).toBuffer();
        } catch {
            // A profile that cannot be written, such as one that is not as long as it says, is left out.
        }
    }

    return await image.png(PNG_OPTIONS).toBuffer();
}

/**
 * How a picture is made small. A WebP that the library shrinks while it loads comes out less sharp, and with
 * darker colours where it is partly transparent, so the library shrinks it after.
 */
const SHRINK_OPTIONS = { fastShrinkOnLoad: false };

/**
 * The colours of 8 bits of a picture of 16 bits. With a colour profile, the library converts RGB colours of 16 bits
 * to Display P3, where a resize mixes colours to others than in sRGB and from where they do not come back to sRGB
 * exactly, and it does not convert grey of 16 bits at all. In 8 bits it converts both to sRGB.
 */
const NARROW_SPACES = { rgb16: /** @type {const} */ ('srgb'), grey16: /** @type {const} */ ('b-w') };

/** The side of the small picture from which the average colour is taken. */
const AVERAGE_SIDE = 16;

/**
 * Makes the thumbnail of a picture. Its colours are converted to sRGB, and it keeps nothing of what the file said
 * about the picture, but for the resolution.
 * @param {Buffer} buffer Picture file
 * @param {object} options Options
 * @param {number} options.width Width of the thumbnail
 * @param {number} options.height Height of the thumbnail
 * @param {boolean} [options.keepsShape] Give the thumbnail the shape of the picture and as many pixels as the width
 * and the height make, where it is otherwise cut to the width and the height
 * @param {boolean} [options.isPng] Write a PNG, which keeps transparency. A JPEG is written otherwise, on black.
 * @param {number} options.quality Quality of the JPEG, from 1 to 100
 * @returns {Promise<Buffer>} Thumbnail file
 */
export async function makeThumbnail(buffer, { width, height, keepsShape = false, isPng = false, quality }) {
    const { image, width: pictureWidth, height: pictureHeight, narrowSpace } = await open(buffer);
    if (narrowSpace) {
        image.pipelineColourspace(narrowSpace);
    }

    if (keepsShape) {
        const shape = pictureWidth / pictureHeight;
        const pixels = width * height;
        // A very long and thin picture keeps one pixel across.
        const thumbnailWidth = Math.max(1, Math.round(Math.sqrt(pixels * shape)));
        const thumbnailHeight = Math.max(1, Math.round(Math.sqrt(pixels / shape)));
        image.resize(thumbnailWidth, thumbnailHeight, { fit: 'fill', ...SHRINK_OPTIONS });
    } else {
        image.resize(width, height, { fit: 'cover', ...SHRINK_OPTIONS });
    }

    return isPng
        ? await image.png(PNG_OPTIONS).toBuffer()
        : await image
              .flatten({ background: '#000000' })
              .jpeg({ quality, chromaSubsampling: '4:4:4', mozjpeg: true })
              .toBuffer();
}

/**
 * @param {Buffer} buffer Picture file
 * @returns {Promise<{ width: number, height: number, averageColor: string }>} The size of the picture once turned,
 * which is how it is shown and how its thumbnail is made, and its average colour, such as `#a0b1c2`. A pixel
 * counts for as much as it is opaque, so it is the colour of what shows.
 */
export async function describePicture(buffer) {
    const { image, width, height, hasTransparency, isConverted, narrowSpace } = await open(buffer);
    if (narrowSpace) {
        image.pipelineColourspace(narrowSpace);
    }

    let picture = image;
    // Colours are multiplied by their opacity to be resized. In 8 bits that leaves nothing of the colour of a pixel
    // that is nearly transparent, nor of the opacity of a few opaque pixels among transparent ones, so a picture
    // with transparency is resized and read in 16 bits.
    if (hasTransparency) {
        // In 16 bits the library converts colours by another way, to colours that are not those of the thumbnail.
        // So they are converted to sRGB first, as for the thumbnail, at the size of the picture.
        if (isConverted) {
            const { data, info } = await image.toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
            picture = sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } });
        }
        picture.pipelineColourspace('rgb16');
    }

    // The mean is taken over a small picture: a resize to one pixel would count the middle for more than the edges.
    // A picture that is smaller still is left as it is, because enlarging it changes the mean.
    const pixels = await picture
        .resize(AVERAGE_SIDE, AVERAGE_SIDE, { fit: 'fill', withoutEnlargement: true, ...SHRINK_OPTIONS })
        .toColourspace(hasTransparency ? 'rgb16' : 'srgb')
        .ensureAlpha()
        .raw({ depth: hasTransparency ? 'ushort' : 'uchar' })
        .toBuffer();
    const samples = hasTransparency ? new Uint16Array(pixels.buffer, pixels.byteOffset, pixels.length / 2) : pixels;

    const sums = [0, 0, 0];
    let opacity = 0;
    for (let offset = 0; offset < samples.length; offset += 4) {
        const alpha = samples[offset + 3];
        opacity += alpha;
        for (let channel = 0; channel < 3; channel++) {
            sums[channel] += samples[offset + channel] * alpha;
        }
    }

    // A sample of 16 bits holds the one of 8 bits in its high byte, which is how the library goes from one to the
    // other: 160 is 40960 and 161 is 41471. The resize leaves a sample slightly off, so the colour of a picture of
    // 8 bits with transparency can be one step off.
    const toByte = hasTransparency ? (/** @type {number} */ sample) => Math.floor(sample / 256) : Math.round;
    const mean = sums.map((sum) => toByte(sum / (opacity || 1)));
    const averageColor = `#${Buffer.from(mean).toString('hex')}`;
    return { width, height, averageColor };
}

/**
 * Makes the picture of a character card from a picture file: a PNG, cropped and resized as asked. An animated PNG
 * is kept as it is, because encoding it again would keep only its still picture.
 * @param {Buffer} buffer Picture file
 * @param {unknown} [crop] Crop to apply. Without one, the picture keeps its size.
 * @returns {Promise<Buffer>} PNG file
 */
export async function toCardPicture(buffer, crop) {
    if (!isAnimatedPng(buffer)) {
        return await avatarToPng(buffer, crop);
    }

    // An animation is refused like any other picture when its still picture cannot be read. It is read down to
    // a small one, so that a large picture is not held whole.
    const { image } = await open(buffer);
    await image.resize(64, 64, { fit: 'inside', withoutEnlargement: true }).raw().toBuffer();
    return buffer;
}

/**
 * Whether a file is an animated PNG. The structure of the file is read, so a text that happens to hold the name
 * of an animation chunk does not count, and an animation that is announced late in the file does.
 * @param {Buffer} buffer Picture file
 * @returns {boolean}
 */
export function isAnimatedPng(buffer) {
    if (!buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
        return false;
    }

    // An animated PNG has an `acTL` chunk before its picture data, so a file that ends without picture data is
    // not one. Each chunk is 4 bytes of length, 4 of name, its data and 4 of checksum.
    let saysAnimation = false;
    for (let offset = 8; offset + 8 <= buffer.length; offset += 12 + buffer.readUInt32BE(offset)) {
        const name = buffer.toString('latin1', offset + 4, offset + 8);
        if (name === 'IDAT' || name === 'IEND') {
            return saysAnimation && name === 'IDAT';
        }
        saysAnimation ||= name === 'acTL';
    }

    return false;
}

/**
 * Whether a file is an animated PNG or an animated WebP, read from the structure of the file.
 * @param {Buffer} buffer Picture file
 * @returns {boolean}
 */
export function isAnimated(buffer) {
    // A WebP with more than a picture starts with an extended header (`VP8X`), whose flags say if it is animated.
    const isExtendedWebp =
        buffer.toString('latin1', 0, 4) === 'RIFF' && buffer.toString('latin1', 8, 16) === 'WEBPVP8X';
    return isAnimatedPng(buffer) || (isExtendedWebp && (buffer[20] & 0x02) !== 0);
}

/**
 * Checks that the image library works on this machine, by encoding a small picture and reading it back.
 * @returns {Promise<string>} What runs: the versions of sharp and libvips, and whether it is the WebAssembly build
 */
export async function checkImages() {
    const picture = await sharp({ create: { width: 4, height: 6, channels: 3, background: '#808080' } })
        .png()
        .toBuffer();
    const avatar = await avatarToPng(picture, { x: 0, y: 0, width: 4, height: 6, want_resize: true });
    const { width, height } = await sharp(avatar).metadata();
    if (width !== AVATAR_WIDTH || height !== AVATAR_HEIGHT) {
        throw new Error(`A ${AVATAR_WIDTH}×${AVATAR_HEIGHT} picture came out as ${width}×${height}`);
    }

    // The WebAssembly build is compiled with Emscripten, and no other build is.
    const build = 'emscripten' in sharp.versions ? ', WebAssembly build' : '';
    return `sharp ${sharp.versions.sharp}, libvips ${sharp.versions.vips}${build}`;
}
