/**
 * Malformed inputs that used to escape the handler's `try`, and a handler that still fails on a missing folder.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'vitest';

import { usePair } from './util/pair.js';

describe('a handler that fails', () => {
    const servers = usePair();

    test.for(
        /** @type {[string, import('./util/pair.js').RequestSpec][]} */ ([
            [
                'the card of a character, with a number for its file',
                {
                    schemaIssue: 'body.avatar_url (expected string)',
                    path: '/api/characters/edit',
                    json: { avatar_url: 1, ch_name: 'Ann' },
                },
            ],
            [
                'a character to delete, with a number for its file',
                {
                    schemaIssue: 'body.avatar_url (expected string)',
                    path: '/api/characters/delete',
                    json: { avatar_url: 1 },
                },
            ],
            [
                'a chat to export, with numbers for its names',
                {
                    schemaIssue:
                        'body.avatar_url (expected string), body.file (expected string), body.exportfilename (expected string)',
                    path: '/api/chats/export',
                    json: { file: 1, exportfilename: 1, format: 'txt', avatar_url: 1 },
                },
            ],
            [
                'an asset to delete, with a list for its name',
                {
                    schemaIssue: 'body.filename (expected string)',
                    path: '/api/assets/delete',
                    json: { category: 'bgm', filename: ['a'] },
                },
            ],
        ]),
    )('%s', async ([, request]) => {
        const visitor = await servers.open();
        await visitor.same(request, 500);
        await visitor.same({ method: 'POST', path: '/api/ping' }, 204);
    });

    test('a route that Hono answers, whose folder is gone', async () => {
        const visitor = await servers.open();
        servers.pair.eachSide((side) => fs.rmSync(path.join(side.userDirectory, 'themes'), { recursive: true }));
        try {
            await visitor.same({ path: '/api/themes/save', json: { name: 'x' } }, 500);
            await visitor.same({ method: 'POST', path: '/api/ping' }, 204);
        } finally {
            servers.pair.eachSide((side) => fs.mkdirSync(path.join(side.userDirectory, 'themes')));
        }
    });
});
