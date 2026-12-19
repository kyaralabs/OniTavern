import fs, { promises as fsPromises } from 'node:fs';
import path from 'node:path';
import sanitize from 'sanitize-filename';
import { createRouter, getBody, getUser, sendFile, sendJson, sendStatus } from '../routing.js';
import { CHAT_BACKUPS_PREFIX, getChatInfo } from './chats.js';

export const router = createRouter();

router.post('/chat/get', async (c) => {
    try {
        const backupModels = [];
        const backupFiles = await fsPromises
            .readdir(getUser(c).directories.backups, { withFileTypes: true })
            .then((d) =>
                d
                    .filter(
                        (d) =>
                            d.isFile() && path.extname(d.name) === '.jsonl' && d.name.startsWith(CHAT_BACKUPS_PREFIX),
                    )
                    .map((d) => d.name),
            );

        for (const name of backupFiles) {
            const filePath = path.join(getUser(c).directories.backups, name);
            const info = await getChatInfo(filePath);
            if (!info || !info.file_name) {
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

router.post('/chat/delete', async (c) => {
    try {
        const { name } = getBody(c);
        const filePath = path.join(getUser(c).directories.backups, sanitize(name));

        if (!path.parse(filePath).base.startsWith(CHAT_BACKUPS_PREFIX)) {
            console.warn('Attempt to delete non-chat backup file:', name);
            return sendStatus(c, 400);
        }

        if (!fs.existsSync(filePath)) {
            return sendStatus(c, 404);
        }

        await fsPromises.unlink(filePath);
        return sendStatus(c, 200);
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});

router.post('/chat/download', async (c) => {
    try {
        const { name } = getBody(c);
        const filePath = path.join(getUser(c).directories.backups, sanitize(name));

        if (!path.parse(filePath).base.startsWith(CHAT_BACKUPS_PREFIX)) {
            console.warn('Attempt to download non-chat backup file:', name);
            return sendStatus(c, 400);
        }

        if (!fs.existsSync(filePath)) {
            return sendStatus(c, 404);
        }

        return sendFile(c, path.resolve(filePath), { download: true });
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});
