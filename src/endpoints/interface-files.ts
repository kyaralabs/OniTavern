import fs from 'node:fs';
import path from 'node:path';

import sanitize from 'sanitize-filename';

import { readJsonFile, removeJsonFile, replaceJsonFile } from '../json-files.ts';
import { createRouter, getUser, sendStatus } from '../routing.ts';
import { getBody } from '../request-body.ts';

function interfaceFiles(folder: 'themes' | 'quick-replies') {
    const router = createRouter();
    const directory = folder === 'themes' ? 'themes' : 'quickreplies';
    for (const action of ['save', 'delete'] as const) {
        router.post('/' + action, (c) => {
            const body = getBody<`POST /api/${typeof folder}/${typeof action}`>(c);
            if (!body.name) return sendStatus(c, 400);

            try {
                const filename = path.join(getUser(c).directories[directory], sanitize(`${body.name}.json`));
                // The settings list contains the names inside the files. A manually renamed
                // file can occupy a different path. Check the actual target before writing.
                if (c.req.header('If-None-Match') === '*' && fs.existsSync(filename)) return sendStatus(c, 412);
                if (c.req.header('If-Match') === '*') {
                    const current = readJsonFile(filename);
                    if (!current || typeof current !== 'object' || !('name' in current) || current.name !== body.name)
                        return sendStatus(c, 412);
                }

                if (action === 'save') replaceJsonFile(filename, body);
                else if (!removeJsonFile(filename) && folder === 'themes') {
                    console.error('Theme file not found:', filename);
                    return sendStatus(c, 404);
                }
            } catch (error) {
                if (folder !== 'themes' || action !== 'delete') throw error;
                console.error(error);
                return sendStatus(c, 500);
            }
            return sendStatus(c, 200);
        });
    }
    return router;
}

export const themesRouter = interfaceFiles('themes');
export const quickRepliesRouter = interfaceFiles('quick-replies');
