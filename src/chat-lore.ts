import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { sync as writeFileAtomicSync } from 'write-file-atomic';

import type { UserDirectoryList } from './users.ts';
import { tryParse } from './util.ts';

type ChatDirectories = Pick<UserDirectoryList, 'chats' | 'groupChats' | 'groups'>;

// Like /chats/get, skip initial blank lines. Avoid loading entire histories just to check the binding.
function readHeader(file: string) {
    const fd = fs.openSync(file, 'r');
    try {
        const decoder = new StringDecoder();
        const buffer = Buffer.allocUnsafe(8192);
        let header = '';
        let started = false;
        for (;;) {
            const count = fs.readSync(fd, buffer);
            if (!count) return header + decoder.end();
            const chunk = decoder.write(buffer.subarray(0, count));
            const start = started ? 0 : chunk.search(/\S/);
            if (start !== -1) {
                started = true;
                const end = chunk.indexOf('\n', start);
                if (end !== -1) return header + chunk.slice(0, end);
            }
            header += chunk;
        }
    } finally {
        fs.closeSync(fd);
    }
}

function bindings<T>(text: string, group: boolean) {
    type Metadata = { world_info?: T };
    const row = tryParse<{ chat_metadata?: Metadata; past_metadata?: Record<string, Metadata> }>(text.trimStart());
    // A headerless group import starts with a message, even if it has extra metadata.
    if (!row || (!group && Object.hasOwn(row, 'mes'))) return [];
    const past = group ? Object.values(row.past_metadata ?? {}) : [];
    return [row.chat_metadata, ...past].map((metadata) => metadata?.world_info);
}

function retarget(file: string, group: boolean, previous: string, next: string) {
    const text = group ? fs.readFileSync(file, 'utf8') : readHeader(file);
    const names = bindings<unknown>(text, group);
    if (!names.includes(previous)) return;

    // Reparse with each JSON string value replaced by its source range. This locates only
    // the bindings and preserves escapes, formatting and large integers in unknown fields.
    const indexed = text.replace(/"(?:\\.|[^"\\])*"(\s*:)?/g, (token, key, start) =>
        key ? token : `[${start},${start + token.length}]`,
    );
    const positions = bindings<[number, number]>(indexed, group);
    const ranges = [];
    for (const [index, name] of names.entries()) {
        if (name !== previous) continue;
        const range = positions[index];
        if (!range) throw new Error('Could not locate chat lorebook binding');
        ranges.push(range);
    }
    let updated = text;
    for (const [start, end] of ranges.sort((a, b) => b[0] - a[0])) {
        updated = updated.slice(0, start) + JSON.stringify(next) + updated.slice(end);
    }

    // Chat revisions hash the file itself. Keep message bytes intact and preserve recents order.
    const { atimeMs, mtimeMs } = fs.statSync(file);
    const original = fs.readFileSync(file);
    const prefix = Buffer.from(text);
    if (!original.subarray(0, prefix.length).equals(prefix)) throw new Error('Chat changed while renaming lorebook');
    writeFileAtomicSync(file, Buffer.concat([Buffer.from(updated), original.subarray(prefix.length)]));
    fs.utimesSync(file, atimeMs / 1000, mtimeMs / 1000);
}

/** Update closed chats too, including root chats and groups still awaiting metadata migration. */
export function retargetChatLore(directories: ChatDirectories, previous: string, next: string) {
    if (previous === next) return;
    function scan(directory: string) {
        const group = directory === directories.groups;
        for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
            const file = path.join(directory, entry.name);
            if (directory === directories.chats && entry.isDirectory()) scan(file);
            if (entry.isFile() && path.extname(entry.name) === (group ? '.json' : '.jsonl')) {
                retarget(file, group, previous, next);
            }
        }
    }
    scan(directories.chats);
    scan(directories.groupChats);
    scan(directories.groups);
}
