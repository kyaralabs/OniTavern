import fs from 'node:fs';
import zlib from 'node:zlib';
import { Buffer } from 'node:buffer';

import encode, { type Chunk } from './png/encode.ts';
import extract from 'png-chunks-extract';
import PNGtext from 'png-chunk-text';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** The largest colour profile that is checked here. A picture with a larger one is left to the image library. */
const MAX_PROFILE_LENGTH = 8_000_000;

/** A letter for each kind of chunk that the server writes. A card is `c`. */
const CHUNK_KINDS = new Map([
    ['IHDR', 'h'],
    ['iCCP', 'p'],
    ['pHYs', 'r'],
    ['IDAT', 'd'],
    ['IEND', 'e'],
]);

/**
 * The order in which the server writes them: the header, a colour profile, the resolution, the picture data, the
 * card, the end.
 */
const SERVER_CHUNK_ORDER = /^hp?r?d+c*e$/;

/** What the header says after the width and the height, for 8-bit RGB and for 8-bit RGBA, not interlaced. */
const SERVER_HEADERS = [0x0802000000, 0x0806000000];

/** @returns The same bytes, not a copy */
const toBuffer = (data: Uint8Array): Buffer => Buffer.from(data.buffer, data.byteOffset, data.byteLength);

/** @returns Whether the chunk holds a character card */
function isCardChunk(chunk: Chunk): boolean {
    if (chunk.name !== 'tEXt') {
        return false;
    }

    // Only the keyword is read: it ends at the first zero byte and has 79 bytes at most. Decoding the whole chunk
    // would build a string of the card it holds, which can be megabytes.
    const data = toBuffer(chunk.data);
    const keywordEnd = data.indexOf(0);
    const keyword = data.toString('latin1', 0, Math.min(keywordEnd === -1 ? data.length : keywordEnd, 80));
    return ['chara', 'ccv3'].includes(keyword.toLowerCase());
}

/** @returns Whether the chunk is a text chunk with a zero byte in its text, which is not valid */
function hasZeroInText(chunk: Chunk): boolean {
    if (chunk.name !== 'tEXt') {
        return false;
    }

    const data = toBuffer(chunk.data);
    const keywordEnd = data.indexOf(0);
    return keywordEnd !== -1 && data.includes(0, keywordEnd + 1);
}

/**
 * Reads the chunks of a PNG, up to the one that ends it.
 * @returns PNG chunks. Nothing for a file that is not a sound PNG: a chunk that is cut
 * short, a wrong checksum or no end.
 */
function readSoundChunks(image: Buffer): Chunk<Buffer>[] | undefined {
    if (!image.subarray(0, 8).equals(PNG_SIGNATURE)) {
        return undefined;
    }

    const chunks: Chunk<Buffer>[] = [];
    // A chunk is its length, its name, its data and the checksum of the name and the data.
    for (let offset = 8; offset + 12 <= image.length;) {
        const dataEnd = offset + 8 + image.readUInt32BE(offset);
        if (
            dataEnd + 4 > image.length ||
            zlib.crc32(image.subarray(offset + 4, dataEnd)) !== image.readUInt32BE(dataEnd)
        ) {
            return undefined;
        }

        const name = image.toString('latin1', offset + 4, offset + 8);
        chunks.push({ name, data: image.subarray(offset + 8, dataEnd) });
        if (name === 'IEND') {
            return chunks;
        }
        offset = dataEnd + 4;
    }

    return undefined;
}

/**
 * @returns Whether it is a colour profile as the image library writes one, as far as its header tells:
 * as long as it says, and for RGB pixels. What follows the header is not checked.
 */
function isServerProfile(data: Buffer): boolean {
    // The chunk is a name of 1 to 79 bytes, a zero byte, the compression method, which is zero, and the profile.
    const nameEnd = data.indexOf(0);
    if (nameEnd < 1 || nameEnd > 79 || data[nameEnd + 1] !== 0) {
        return false;
    }

    try {
        const profile = zlib.inflateSync(data.subarray(nameEnd + 2), {
            rejectGarbageAfterEnd: true,
            maxOutputLength: MAX_PROFILE_LENGTH,
        });
        return (
            profile.length >= 128 &&
            profile.readUInt32BE(0) === profile.length &&
            profile.toString('latin1', 36, 40) === 'acsp' &&
            profile.toString('latin1', 16, 20) === 'RGB '
        );
    } catch {
        return false;
    }
}

/**
 * Whether a PNG is in the form in which the server encodes a picture: 8-bit RGB or RGBA, not interlaced, and no
 * chunk but the header, an RGB colour profile, the resolution, the picture data, the card and an empty end, in
 * that order. Encoding such a picture again gives the same picture, so it can be skipped. When its picture data
 * is damaged, the image library either refuses it, and the file is kept as it is then too, or reads the pixels
 * that the file holds.
 */
function isServerEncoded(chunks: Chunk<Buffer>[]): boolean {
    const kinds = chunks.map((chunk) => (isCardChunk(chunk) ? 'c' : (CHUNK_KINDS.get(chunk.name) ?? '?')));
    if (!SERVER_CHUNK_ORDER.test(kinds.join(''))) {
        return false;
    }

    // The header is the width, the height, the bit depth, the colour type, the compression method, the filter
    // method and the interlace method. The resolution is two numbers and a unit, which is 0 or 1.
    const header = chunks[0].data;
    return (
        header.length === 13 &&
        SERVER_HEADERS.includes(header.readUIntBE(8, 5)) &&
        chunks.every((chunk, index) => kinds[index] !== 'p' || isServerProfile(chunk.data)) &&
        chunks.every((chunk, index) => kinds[index] !== 'r' || (chunk.data.length === 9 && chunk.data[8] <= 1)) &&
        chunks[chunks.length - 1].data.length === 0
    );
}

/**
 * Puts Character metadata in the chunks of a PNG, as a V2 chunk ('chara') and a V3 chunk ('ccv3') that replace
 * the ones it has.
 */
function encodeWithCard(allChunks: Chunk[], data: string): Buffer<ArrayBuffer> {
    const chunks = allChunks.filter((chunk) => !isCardChunk(chunk));

    // Add new v2 chunk before the IEND chunk
    const base64EncodedData = Buffer.from(data, 'utf8').toString('base64');
    chunks.splice(-1, 0, PNGtext.encode('chara', base64EncodedData));

    // Try adding v3 chunk before the IEND chunk
    try {
        //change v2 format to v3
        const v3Data = JSON.parse(data);
        v3Data.spec = 'chara_card_v3';
        v3Data.spec_version = '3.0';

        const base64EncodedData = Buffer.from(JSON.stringify(v3Data), 'utf8').toString('base64');
        chunks.splice(-1, 0, PNGtext.encode('ccv3', base64EncodedData));
    } catch {
        // Ignore errors when adding v3 chunk
    }

    return Buffer.from(encode(chunks));
}

/** Writes Character metadata to a PNG image buffer. Every chunk but the card stays as it is. */
export const write = (image: Buffer, data: string): Buffer<ArrayBuffer> => {
    const chunks = extract(new Uint8Array(image));
    if (chunks.some(hasZeroInText)) {
        // As when every text chunk was decoded to find the card.
        throw new Error('Invalid NULL character found. 0x00 character is not permitted in tEXt content');
    }

    return encodeWithCard(chunks, data);
};

/**
 * Writes Character metadata to a PNG image buffer, if its picture is in the form in which the server encodes one.
 * @returns PNG image buffer with metadata. Nothing for a PNG in another form, whose picture
 * the server encodes before it stores it.
 */
export const writeIfServerEncoded = (image: Buffer, data: string): Buffer | undefined => {
    const chunks = readSoundChunks(image);
    // A text with a zero byte in it is not valid. Whether the save drops it or fails is up to the image library.
    const isInServerForm = chunks && !chunks.some(hasZeroInText) && isServerEncoded(chunks);
    return isInServerForm ? encodeWithCard(chunks, data) : undefined;
};

/**
 * Reads Character metadata from a PNG image buffer.
 * Supports both V2 (chara) and V3 (ccv3). V3 (ccv3) takes precedence.
 */
export const read = (image: Buffer): string => {
    const chunks = extract(new Uint8Array(image));

    const textChunks = chunks.filter((chunk) => chunk.name === 'tEXt').map((chunk) => PNGtext.decode(chunk.data));

    if (textChunks.length === 0) {
        console.error('PNG metadata does not contain any text chunks.');
        throw new Error('No PNG metadata.');
    }

    const ccv3Index = textChunks.findIndex((chunk) => chunk.keyword.toLowerCase() === 'ccv3');

    if (ccv3Index > -1) {
        return Buffer.from(textChunks[ccv3Index].text, 'base64').toString('utf8');
    }

    const charaIndex = textChunks.findIndex((chunk) => chunk.keyword.toLowerCase() === 'chara');

    if (charaIndex > -1) {
        return Buffer.from(textChunks[charaIndex].text, 'base64').toString('utf8');
    }

    console.error('PNG metadata does not contain any character data.');
    throw new Error('No PNG metadata.');
};

// A rename must not upgrade a V2-only file, replace the picture, or copy
// the V3 metadata over a distinct V2 fallback. Check both chunks in place.
export function retargetCardLore(image: Buffer, previous: string, next: string) {
    const chunks: Chunk[] | undefined = readSoundChunks(image);
    if (!chunks) return;
    let changed = false;
    for (const [index, chunk] of chunks.entries()) {
        if (!isCardChunk(chunk)) continue;
        let keyword: string;
        let card: { data?: { extensions?: { world?: string } } };
        try {
            const metadata = PNGtext.decode(chunk.data);
            keyword = metadata.keyword;
            card = JSON.parse(Buffer.from(metadata.text, 'base64').toString('utf8'));
        } catch {
            continue;
        }
        const links = card?.data?.extensions;
        if (links?.world !== previous) continue;
        links.world = next;
        chunks[index] = PNGtext.encode(keyword, Buffer.from(JSON.stringify(card)).toString('base64'));
        changed = true;
    }
    if (changed) return Buffer.from(encode(chunks));
}

/** Parses a card image and returns the character metadata. */
export const parse = async (cardUrl: string, format = 'png'): Promise<string> => {
    if (format !== 'png') {
        throw new Error('Unsupported format');
    }
    return read(fs.readFileSync(cardUrl));
};
