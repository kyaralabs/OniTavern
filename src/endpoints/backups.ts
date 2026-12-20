import fs, { promises as fsPromises } from 'node:fs';
import path from 'node:path';
import sanitize from 'sanitize-filename';
import { type Context, createRouter, getUser, sendFile, sendJson, sendStatus } from '../routing.ts';
import { getBody } from '../request-body.ts';
import { type ChatInfo, CHAT_BACKUPS_PREFIX, getChatInfo } from './chats.ts';

export const router = createRouter();

router.post('/chat/get', async (c) => {
    try {
        const backupModels: ChatInfo[] = [];
        const { backups } = getUser(c).directories;
        const entries = await fsPromises.readdir(backups, { withFileTypes: true });
        for (const entry of entries) {
            if (
                !entry.isFile() ||
                path.extname(entry.name) !== '.jsonl' ||
                !entry.name.startsWith(CHAT_BACKUPS_PREFIX)
            ) {
                continue;
            }
            const info = await getChatInfo(path.join(backups, entry.name));
            if (!info?.file_name) {
                continue;
            }
            backupModels.push(info);
        }

        return sendJson(c, backupModels);
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});

function getChatBackupPath(c: Context, action: 'delete' | 'download'): string | Response {
    const { name } = getBody<`POST /api/backups/chat/${typeof action}`>(c);
    const filePath = path.join(getUser(c).directories.backups, sanitize(name));
    if (!path.basename(filePath).startsWith(CHAT_BACKUPS_PREFIX)) {
        console.warn(`Attempt to ${action} non-chat backup file:`, name);
        return sendStatus(c, 400);
    }
    return fs.existsSync(filePath) ? filePath : sendStatus(c, 404);
}

router.post('/chat/delete', async (c) => {
    try {
        const filePath = getChatBackupPath(c, 'delete');
        if (typeof filePath !== 'string') return filePath;

        await fsPromises.unlink(filePath);
        return sendStatus(c, 200);
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});

router.post('/chat/download', async (c) => {
    try {
        const filePath = getChatBackupPath(c, 'download');
        if (typeof filePath !== 'string') return filePath;

        return sendFile(c, path.resolve(filePath), { download: true });
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});
