import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { expect } from 'vitest';
import extract from 'png-chunks-extract';
import PNGtext from 'png-chunk-text';
import sharp from 'sharp';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * Reads every file of a user data folder into a comparable form: parsed JSON, parsed JSON lines, the character
 * card chunks, chunk names and pixels of a PNG. Comparing these instead of bytes keeps a diff readable, and lets
 * a PNG be re-encoded without being reported as changed.
 * @param {string} root Folder to read
 * @param {Map<string, object>} [cache] What earlier calls read, for a caller that reads the same folder many
 * times: a file whose size and time of change are the same is not read again
 * @returns {Promise<Record<string, object>>} Representation of each file, by path relative to the root
 */
export async function readDataState(root, cache) {
    /** @type {Record<string, object>} */
    const state = {};
    const files = fs
        .readdirSync(root, { recursive: true, withFileTypes: true })
        .filter((x) => x.isFile())
        .map((x) => path.relative(root, path.join(x.parentPath, x.name)).split(path.sep).join('/'))
        .sort();

    for (const file of files) {
        const { size, mtimeMs } = fs.statSync(path.join(root, file));
        const key = `${file}:${size}:${mtimeMs}`;
        state[file] = cache?.get(key) ?? (await describeFile(file, fs.readFileSync(path.join(root, file))));
        cache?.set(key, state[file]);
    }

    return state;
}

/**
 * @param {string} file File path
 * @param {Buffer} buffer File contents
 * @returns {Promise<object>}
 */
async function describeFile(file, buffer) {
    const ext = path.extname(file).toLowerCase();
    const text = buffer.toString('utf8');

    if (ext === '.json') {
        try {
            const value = JSON.parse(text);
            return { kind: 'json', format: getJsonFormat(text, value), value };
        } catch {
            return { kind: 'text', text };
        }
    }

    if (ext === '.jsonl') {
        const lines = text.split('\n');
        const trailingNewline = text.endsWith('\n');
        if (trailingNewline) {
            lines.pop();
        }
        return {
            kind: 'jsonl',
            trailingNewline,
            lines: lines.map((line) => {
                try {
                    return JSON.parse(line);
                } catch {
                    return { '(unparsable line)': line };
                }
            }),
        };
    }

    if (ext === '.png' && buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
        const pngChunks = extract(new Uint8Array(buffer));
        /** @type {Record<string, any>} */
        const chunks = {};
        for (const chunk of pngChunks) {
            if (chunk.name !== 'tEXt') {
                continue;
            }
            const { keyword, text: value } = PNGtext.decode(chunk.data);
            try {
                chunks[keyword] = JSON.parse(Buffer.from(value, 'base64').toString('utf8'));
            } catch {
                chunks[keyword] = value;
            }
        }
        // The chunk names in file order, a run of the same name counted once: shows which chunks a save keeps.
        const structure = pngChunks
            .map((chunk) => chunk.name)
            .filter((name, index, names) => name !== names[index - 1])
            .join(' ');
        return { kind: 'png', pixels: await describePixels(buffer, pngChunks), structure, chunks };
    }

    if (ext === '.png') {
        // A thumbnail has the name of its picture, and is a JPEG.
        try {
            const { format } = await sharp(buffer).metadata();
            const { data, info } = await sharp(buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
            return { kind: 'picture', format, pixels: `${info.width}x${info.height} ${sha256(data)}` };
        } catch {
            // No picture: described by its bytes, below.
        }
    }

    if (['.log', '.txt', '.yaml', '.css', '.md'].includes(ext)) {
        return { kind: 'text', text };
    }

    return { kind: 'binary', sha256: sha256(buffer), size: buffer.length };
}

/**
 * @param {Buffer} buffer PNG file
 * @param {{ name: string, data: Uint8Array }[]} pngChunks Its chunks
 * @returns {Promise<string>} The size and a hash of the decoded pixels. For an animated PNG, which is stored
 * without being decoded, a hash of the chunks that hold the frames.
 */
async function describePixels(buffer, pngChunks) {
    const names = pngChunks.map((chunk) => chunk.name);
    const isAnimated = names.includes('acTL') && names.indexOf('acTL') < names.indexOf('IDAT');
    if (isAnimated) {
        const frames = pngChunks.filter((chunk) => ['IHDR', 'acTL', 'fcTL', 'IDAT', 'fdAT'].includes(chunk.name));
        return `animated ${sha256(Buffer.concat(frames.map((chunk) => chunk.data)))}`;
    }
    const { data, info } = await sharp(buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    return `${info.width}x${info.height} ${sha256(data)}`;
}

/**
 * @param {string} text JSON text
 * @param {any} value Parsed value
 * @returns {string} How the JSON is formatted
 */
function getJsonFormat(text, value) {
    if (text === JSON.stringify(value, null, 4)) return 'indent-4';
    if (text === JSON.stringify(value, null, 2)) return 'indent-2';
    if (text === JSON.stringify(value)) return 'minified';
    return 'other';
}

/**
 * @param {Uint8Array} data Data to hash
 * @returns {string} Short hex digest
 */
function sha256(data) {
    return crypto.createHash('sha256').update(data).digest('hex').slice(0, 16);
}

/**
 * Lists the differences between two data states, file by file.
 * @param {Record<string, any>} before State before
 * @param {Record<string, any>} after State after
 * @returns {Record<string, any>} Changes by file: `added`, `removed`, or the list of changed values
 */
export function diffDataStates(before, after) {
    /** @type {Record<string, any>} */
    const changes = {};
    const files = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();

    for (const file of files) {
        if (!(file in before)) {
            changes[file] = { added: summarize(after[file]) };
        } else if (!(file in after)) {
            changes[file] = { removed: summarize(before[file]) };
        } else {
            /** @type {object[]} */
            const details = [];
            if (before[file].kind === 'jsonl' && after[file].kind === 'jsonl') {
                diffValues(before[file].trailingNewline, after[file].trailingNewline, 'trailingNewline', details);
                diffLines(before[file].lines, after[file].lines, details);
            } else {
                diffValues(before[file], after[file], '', details);
            }
            if (details.length > 0) {
                changes[file] = details;
            }
        }
    }

    return changes;
}

/**
 * A short description of an added or removed file.
 * @param {any} entry File representation
 * @returns {any}
 */
function summarize(entry) {
    switch (entry.kind) {
        case 'jsonl':
            return { kind: 'jsonl', lines: entry.lines.length };
        case 'json':
            return {
                kind: 'json',
                keys: entry.value && typeof entry.value === 'object' ? Object.keys(entry.value) : [],
            };
        case 'png':
            return { kind: 'png', pixels: entry.pixels, structure: entry.structure, chunks: Object.keys(entry.chunks) };
        default:
            return { kind: entry.kind };
    }
}

/**
 * Diffs two lists of JSON lines: lines inserted or removed are reported as such (not as a shift of every following
 * line), and a removed line followed by an added one is reported as the changes inside that line.
 * @param {any[]} a Lines before
 * @param {any[]} b Lines after
 * @param {object[]} out Collected changes
 */
function diffLines(a, b, out) {
    const sa = a.map((x) => JSON.stringify(x));
    const sb = b.map((x) => JSON.stringify(x));
    // Longest common subsequence table
    const lcs = Array.from({ length: sa.length + 1 }, () => new Array(sb.length + 1).fill(0));
    for (let i = sa.length - 1; i >= 0; i--) {
        for (let j = sb.length - 1; j >= 0; j--) {
            lcs[i][j] = sa[i] === sb[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
        }
    }
    /** @type {{ op: 'removed'|'added', index: number }[]} */
    let pending = [];
    const flush = () => {
        const removed = pending.filter((x) => x.op === 'removed');
        const added = pending.filter((x) => x.op === 'added');
        const paired = Math.min(removed.length, added.length);
        for (let k = 0; k < paired; k++) {
            diffValues(a[removed[k].index], b[added[k].index], `lines[${added[k].index}]`, out);
        }
        for (const x of removed.slice(paired)) out.push({ path: `lines[${x.index}]`, removedLine: a[x.index] });
        for (const x of added.slice(paired)) out.push({ path: `lines[${x.index}]`, addedLine: b[x.index] });
        pending = [];
    };
    let i = 0;
    let j = 0;
    while (i < sa.length || j < sb.length) {
        if (i < sa.length && j < sb.length && sa[i] === sb[j]) {
            flush();
            i++;
            j++;
        } else if (j < sb.length && (i === sa.length || lcs[i][j + 1] >= lcs[i + 1][j])) {
            pending.push({ op: 'added', index: j++ });
        } else {
            pending.push({ op: 'removed', index: i++ });
        }
    }
    flush();
}

/**
 * @param {any} a Value before
 * @param {any} b Value after
 * @param {string} at Path so far
 * @param {object[]} out Collected changes
 */
function diffValues(a, b, at, out) {
    const isObject = (x) => x !== null && typeof x === 'object';
    if (isObject(a) && isObject(b) && Array.isArray(a) === Array.isArray(b)) {
        const keys = Array.isArray(a)
            ? Array.from({ length: Math.max(a.length, b.length) }, (_, i) => String(i))
            : [...new Set([...Object.keys(a), ...Object.keys(b)])];
        for (const key of keys) {
            const next = Array.isArray(a) ? `${at}[${key}]` : at ? `${at}.${key}` : key;
            if (!(key in a)) {
                out.push({ path: next, added: b[key] });
            } else if (!(key in b)) {
                out.push({ path: next, removed: a[key] });
            } else {
                diffValues(a[key], b[key], next, out);
            }
        }
        return;
    }

    if (!Object.is(a, b)) {
        out.push({ path: at, before: a, after: b });
    }
}

/**
 * Replaces values that change on every run (generated IDs, the current time) with placeholders.
 * @param {any} value Value to normalize
 * @param {object} options
 * @param {number} options.since Start of the test run, in milliseconds since the epoch
 * @returns {any} Normalized copy
 */
export function normalizeVolatile(value, { since }) {
    const now = Date.now() + 60_000;
    const isRecent = (ms) => ms >= since - 60_000 && ms <= now;
    const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

    /** @type {(text: string) => string} */
    const normalizeString = (text) =>
        text
            .replace(uuid, '<uuid>')
            .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g, (m) =>
                isRecent(Date.parse(m)) ? '<now:iso>' : m,
            )
            .replace(/(\d{4})-(\d{1,2})-(\d{1,2})@(\d{2})h(\d{2})m(\d{2})s(\d{3}ms)?/g, (m, y, mo, d, h, mi, s) =>
                isRecent(Date.UTC(+y, +mo - 1, +d, +h, +mi, +s)) ? '<now:humanized>' : m,
            )
            .replace(/(?<!\d)\d{8}-\d{6}(?!\d)/g, '<now:timestamp>')
            .replace(/(?<!\d)\d{13}(?!\d)/g, (m) => (isRecent(Number(m)) ? '<now:ms>' : m));

    const walk = (x) => {
        if (typeof x === 'string') return normalizeString(x);
        if (typeof x === 'number' && Number.isFinite(x) && isRecent(Math.round(x))) return '<now:ms>';
        if (Array.isArray(x)) return x.map(walk);
        if (x && typeof x === 'object') {
            return Object.fromEntries(Object.entries(x).map(([k, v]) => [normalizeString(k), walk(v)]));
        }
        return x;
    };

    return walk(value);
}

/**
 * Compares a value with a JSON snapshot file. With `UPDATE_GOLDEN=1`, writes the file instead.
 * @param {any} actual Value to compare
 * @param {string} file Snapshot file
 */
export function expectJsonSnapshot(actual, file) {
    const text = JSON.stringify(actual, null, 4) + '\n';
    if (process.env.UPDATE_GOLDEN === '1') {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text);
        return;
    }
    if (!fs.existsSync(file)) {
        throw new Error(`Snapshot ${file} does not exist. Run the tests with UPDATE_GOLDEN=1 to create it.`);
    }
    expect(actual).toEqual(JSON.parse(fs.readFileSync(file, 'utf8')));
}
