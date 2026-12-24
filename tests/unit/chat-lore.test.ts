import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';

import { retargetChatLore } from '../../src/chat-lore.ts';

let root: string;
let directories: Parameters<typeof retargetChatLore>[0];

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-lore-'));
    directories = {
        chats: path.join(root, 'chats'),
        groupChats: path.join(root, 'group chats'),
        groups: path.join(root, 'groups'),
    };
    for (const dir of Object.values(directories)) fs.mkdirSync(dir);
    fs.mkdirSync(path.join(directories.chats, 'Ada'));
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

test('only the binding changes in root, character and group chat headers, preserving recents order', () => {
    const files = [
        path.join(directories.chats, 'root.jsonl'),
        path.join(directories.chats, 'Ada', 'closed.jsonl'),
        path.join(directories.groupChats, 'older.jsonl'),
    ];
    const prefix = '\uFEFF\r\n  {"note":"' + '猫'.repeat(3100) + '","chat_metadata":{"integrity":"old","world_info" : ';
    const suffix = ',"counter":9007199254740993,"other":{"world_info":"old"}}}\r\n';
    const messages = Buffer.from('{"mes":"old","chat_metadata":{"world_info":"old"}}\r\nbroken row\n');
    const original = Buffer.concat([Buffer.from(prefix + '"\\u006fld"' + suffix), messages]);
    for (const file of files) {
        fs.writeFileSync(file, original);
        fs.utimesSync(file, 1700000000, 1700000000);
    }

    retargetChatLore(directories, 'old', 'New "book"');

    for (const file of files) {
        expect(fs.readFileSync(file)).toEqual(
            Buffer.concat([Buffer.from(prefix + '"New \\"book\\""' + suffix), messages]),
        );
        expect(fs.statSync(file).mtimeMs).toBe(1700000000000);
    }
});

test('legacy groups retain unrelated fields while the active and past chats follow a rename', () => {
    const file = path.join(directories.groups, 'team.json');
    const group = (name: string) =>
        JSON.stringify(
            {
                name: 'old',
                past_metadata: {
                    previous: { world_info: name, note: 'old' },
                    123: { world_info: 'Old' },
                    456: { world_info: name },
                },
                chat_metadata: { world_info: name },
                extra: { world_info: 'old' },
            },
            null,
            2,
        );
    fs.writeFileSync(file, group('old'));
    retargetChatLore(directories, 'old', 'The next book');
    expect(fs.readFileSync(file, 'utf8')).toBe(group('The next book'));
});

test('does not rewrite unrelated files, messages, malformed headers or backups', () => {
    const binding = '{"chat_metadata":{"world_info":"old"}}';
    const backup = path.join(directories.chats, 'Ada', 'backup');
    fs.mkdirSync(backup);
    const files = new Map([
        [path.join(directories.groupChats, 'import.jsonl'), '{"mes":"Hi","chat_metadata":{"world_info":"old"}}'],
        [path.join(directories.chats, 'broken.jsonl'), '{\n' + binding],
        [path.join(directories.chats, 'other.jsonl'), '{"chat_metadata":{"world_info":"older"}}\n' + binding],
        [path.join(directories.chats, 'other.json'), binding],
        [path.join(backup, 'prior.jsonl'), binding],
        [path.join(directories.groups, 'unused.jsonl'), binding],
    ]);
    for (const [file, text] of files) fs.writeFileSync(file, text);
    const original = [...files.keys()].map((file) => fs.statSync(file).ino);
    retargetChatLore(directories, 'old', 'new');
    for (const [file, text] of files) expect(fs.readFileSync(file, 'utf8')).toBe(text);
    expect([...files.keys()].map((file) => fs.statSync(file).ino)).toEqual(original);
});

test('an unreadable chat directory aborts the rename without creating storage', () => {
    fs.rmdirSync(directories.groupChats);
    expect(() => retargetChatLore(directories, 'old', 'new')).toThrow();
    expect(fs.existsSync(directories.groupChats)).toBe(false);
});
