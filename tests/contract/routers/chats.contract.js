import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';

import { formWithFile, GOLDEN } from '../util/fixtures.js';
import { usePair } from '../util/pair.js';

describe('chats', () => {
    const servers = usePair({ userTemplate: GOLDEN });
    const mira = { avatar_url: 'Mira.png', character_name: 'Mira', user_name: 'Ivy' };

    test('text export uses the displayed messages and JSONL export keeps every line as saved', async () => {
        const visitor = await servers.open();
        const raw = [
            { chat_metadata: {} },
            { name: 'Ivy', mes: 'Where?' },
            { is_system: true, mes: 'Hidden' },
            { name: 'Mira', mes: 'Here', extra: { display_text: 'Ici\r\n☂' } },
        ]
            .map((line) => JSON.stringify(line))
            .join('\r\n');
        const chat = { avatar_url: mira.avatar_url, file: 'export.jsonl', is_group: false };
        servers.pair.eachSide(({ userDirectory }) =>
            fs.writeFileSync(path.join(userDirectory, 'chats/Mira', chat.file), raw),
        );

        const text = await visitor.same(
            {
                path: '/api/chats/export',
                json: { ...chat, format: 'txt', exportfilename: 'Mira.txt' },
            },
            200,
        );
        expect(text.json).toEqual({ message: 'Chat saved to Mira.txt', result: 'Ivy: Where?\n\nMira: Ici\n☂\n\n' });
        const jsonl = await visitor.same(
            {
                path: '/api/chats/export',
                json: { ...chat, format: 'jsonl', exportfilename: 'Mira.jsonl' },
            },
            200,
        );
        expect(jsonl.json.result).toBe(raw);
    });

    test('a JSONL upload becomes a chat and leaves no temporary copy', async () => {
        const visitor = await servers.open();
        const raw = '{"chat_metadata":{}}\n{"name":"Mira","mes":"Welcome"}';
        const form = formWithFile('welcome.jsonl', raw, { ...mira, file_type: 'jsonl' });
        const replies = await visitor.send({ path: '/api/chats/import', form });
        expect(visitor.compare(replies, 200).json.res).toBe(true);
        servers.pair.eachSide(({ name, userDirectory, dataRoot }) => {
            const [file] = JSON.parse(String(replies[name].exchange.body)).fileNames;
            expect(fs.readFileSync(path.join(userDirectory, 'chats/Mira', file), 'utf8')).toBe(raw);
            expect(fs.readdirSync(path.join(dataRoot, '_uploads'))).toEqual([]);
        });
    });
});
