import { readChats, replyInTurn } from '../util/chat-steps.ts';
import { openChat, executeScript, scriptChat } from './actions.ts';
import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '../util/e2e-fixtures.ts';
import { restoreGoldenData } from './golden-utils.ts';

test('/ask writes only to the original chat', async ({ page, server, mock }) => {
    restoreGoldenData(server.dataRoot, mock.url);
    await openChat(page, scriptChat);
    const other = path.join(server.userDir, 'chats', 'Mira');
    const snapshot = () =>
        fs
            .readdirSync(other)
            .sort()
            .map((f) => fs.readFileSync(path.join(other, f), 'utf8'));
    const before = snapshot();
    const writes: string[] = [];
    page.on('request', (req) => {
        if (/chats\/(save|patch)$/.test(req.url())) writes.push(req.postDataJSON().avatar_url);
    });
    replyInTurn(mock, ['Take the ferry.']);
    await executeScript(page, '/ask name=Mira Which way?');
    await expect
        .poll(
            () =>
                readChats(server, 'Vela')
                    .find((chat) => chat.file === scriptChat + '.jsonl')
                    ?.messages.at(-1)?.mes,
        )
        .toBe('*Take the ferry.');
    expect(mock.generations).toHaveLength(1);
    expect(snapshot()).toEqual(before);
    expect(new Set(writes)).toEqual(new Set(['Vela.png']));
});
