import { beforeAll, beforeEach, afterEach, describe, test, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// chats.ts reads these config values at module load. Environment variables take
// precedence over config.yaml, so setting them here lets the module import
// without a config file present. The throttle interval is zeroed so lodash
// throttle timers don't keep the test process alive.
process.env.SILLYTAVERN_BACKUPS_CHAT_ENABLED = 'false';
process.env.SILLYTAVERN_BACKUPS_CHAT_MAXTOTALBACKUPS = '-1';
process.env.SILLYTAVERN_BACKUPS_CHAT_THROTTLEINTERVAL = '0';
process.env.SILLYTAVERN_BACKUPS_CHAT_CHECKINTEGRITY = 'true';

let chats: typeof import('../../src/endpoints/chats.ts');

beforeAll(async () => {
    chats = await import('../../src/endpoints/chats.ts');
});

const BOM = String.fromCharCode(0xfeff);
const SLUG = '1e6905db-bab6-4901-913b-06d18cab5a8f';
const OTHER_SLUG = 'f1c1d103-464a-418a-a643-f9dab81589b9';

/** Builds a chat array like the client sends it. */
function makeChat(slug: string | null) {
    const metadata = slug ? { integrity: slug } : {};
    return [
        { user_name: 'User', character_name: 'Char', chat_metadata: metadata },
        { name: 'Char', is_user: false, mes: 'Hello' },
    ];
}

/** Serializes a chat array the same way trySaveChat does. */
function toJsonl(chatData: object[]): string {
    return chatData.map((m) => JSON.stringify(m)).join('\n');
}

describe('trySaveChat integrity check', () => {
    let tmpDir: string;
    let chatFile: string;
    let backupDir: string;

    beforeEach(() => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-chat-integrity-'));
        chatFile = path.join(tmpDir, 'chat.jsonl');
        backupDir = path.join(tmpDir, 'backups');
        fs.mkdirSync(backupDir);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    function save(chatData: ReturnType<typeof makeChat>, { force = false } = {}) {
        return chats.trySaveChat(chatData, chatFile, force, 'default-user', 'Char', backupDir);
    }

    test('writes a new file when none exists', async () => {
        const chatData = makeChat(SLUG);
        await save(chatData);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(toJsonl(chatData));
    });

    test('overwrites when the integrity slug matches and only ctime changed during the header read', async () => {
        fs.writeFileSync(chatFile, toJsonl(makeChat(SLUG)));
        const before = fs.statSync(chatFile, { bigint: true });
        before.ctimeNs -= 1n;
        vi.spyOn(fs, 'statSync').mockReturnValueOnce(before);
        const newChat = makeChat(SLUG);
        newChat[1].mes = 'Updated';
        await save(newChat);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(toJsonl(newChat));
    });

    test('keeps a same-size edit made during the header read', async () => {
        const original = toJsonl(makeChat(SLUG));
        fs.writeFileSync(chatFile, original);
        fs.utimesSync(chatFile, 1, 1);
        const pending = save(makeChat(SLUG));
        const edited = original.replace('Hello', 'World');
        fs.writeFileSync(chatFile, edited);
        await expect(pending).rejects.toThrow(/file changed during the integrity check/i);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(edited);
    });

    test('refuses to overwrite when the integrity slug mismatches and keeps the original bytes', async () => {
        const originalBytes = toJsonl(makeChat(SLUG));
        fs.writeFileSync(chatFile, originalBytes);
        await expect(save(makeChat(OTHER_SLUG))).rejects.toThrow(/integrity check failed/i);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(originalBytes);
    });

    test('overwrites a legacy chat whose header has no integrity metadata', async () => {
        const legacyHeader = JSON.stringify({ user_name: 'User', character_name: 'Char', create_date: '2023-01-01' });
        fs.writeFileSync(chatFile, legacyHeader + '\n' + JSON.stringify({ name: 'Char', mes: 'Old' }));
        const newChat = makeChat(SLUG);
        await save(newChat);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(toJsonl(newChat));
    });

    test('overwrites an empty file', async () => {
        fs.writeFileSync(chatFile, '');
        const newChat = makeChat(SLUG);
        await save(newChat);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(toJsonl(newChat));
    });

    test('refuses to overwrite a non-empty file with an unparseable first line and keeps the original bytes', async () => {
        const originalBytes = 'this is not json{{{';
        fs.writeFileSync(chatFile, originalBytes);
        await expect(save(makeChat(SLUG))).rejects.toThrow(/integrity check failed/i);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(originalBytes);
    });

    test('refuses to overwrite a truncated header and keeps the original bytes', async () => {
        const originalBytes = toJsonl(makeChat(SLUG)).slice(0, 25);
        fs.writeFileSync(chatFile, originalBytes);
        await expect(save(makeChat(SLUG))).rejects.toThrow(/integrity check failed/i);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(originalBytes);
    });

    test('refuses to overwrite when the first line parses to a non-object', async () => {
        const originalBytes = '42\n' + JSON.stringify({ name: 'Char', mes: 'Orphan' });
        fs.writeFileSync(chatFile, originalBytes);
        await expect(save(makeChat(SLUG))).rejects.toThrow(/integrity check failed/i);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(originalBytes);
    });

    test('refuses to overwrite when the file starts with a blank line but has content below', async () => {
        const originalBytes = '\n' + toJsonl(makeChat(SLUG));
        fs.writeFileSync(chatFile, originalBytes);
        await expect(save(makeChat(SLUG))).rejects.toThrow(/integrity check failed/i);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(originalBytes);
    });

    test('ignores a UTF-8 BOM in front of a valid matching header', async () => {
        fs.writeFileSync(chatFile, BOM + toJsonl(makeChat(SLUG)));
        const newChat = makeChat(SLUG);
        newChat[1].mes = 'Updated';
        await save(newChat);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(toJsonl(newChat));
    });

    test('still checks the integrity slug behind a UTF-8 BOM', async () => {
        const originalBytes = BOM + toJsonl(makeChat(SLUG));
        fs.writeFileSync(chatFile, originalBytes);
        await expect(save(makeChat(OTHER_SLUG))).rejects.toThrow(/integrity check failed/i);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(originalBytes);
    });

    test('force overwrites a corrupted file when the user confirmed', async () => {
        fs.writeFileSync(chatFile, 'this is not json{{{');
        const newChat = makeChat(SLUG);
        await save(newChat, { force: true });
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(toJsonl(newChat));
    });

    test('force overwrites a mismatching file when the user confirmed', async () => {
        fs.writeFileSync(chatFile, toJsonl(makeChat(SLUG)));
        const newChat = makeChat(OTHER_SLUG);
        await save(newChat, { force: true });
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(toJsonl(newChat));
    });

    test('a missing integrity slug cannot overwrite a protected chat', async () => {
        const original = toJsonl(makeChat(SLUG));
        fs.writeFileSync(chatFile, original);
        await expect(save(makeChat(null))).rejects.toThrow(/integrity check failed/i);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(original);
    });

    test('two concurrent saves cannot both claim a missing file', async () => {
        const results = await Promise.allSettled([save(makeChat(SLUG)), save(makeChat(OTHER_SLUG))]);
        expect(results.map((result) => result.status)).toEqual(['fulfilled', 'rejected']);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(toJsonl(makeChat(SLUG)));
    });
});
