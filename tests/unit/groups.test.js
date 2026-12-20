import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { router as groupsRouter } from '../../src/endpoints/groups.ts';
import { listen } from '../util/listen.js';

describe('Group chats', () => {
    /** @type {string} */
    let groupsDir;
    /** @type {string} */
    let groupChats;
    /** @type {string} */
    let baseUrl;
    /** @type {() => Promise<void>} */
    let close;

    beforeAll(async () => {
        groupsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-groups-'));
        groupChats = path.join(groupsDir, 'chats');
        fs.mkdirSync(groupChats);
        ({ url: baseUrl, close } = await listen(
            groupsRouter,
            '/groups',
            /** @type {import('../../src/routing.ts').Visitor} */ ({ directories: { groups: groupsDir, groupChats } }),
        ));
    });

    afterAll(async () => {
        await close();
        fs.rmSync(groupsDir, { recursive: true, force: true });
    });

    /** @typedef {{id: string, hideMutedSprites?: boolean}} Group */

    /**
     * @param {object} body What the group editor sends
     * @returns {Promise<{ answer: Group, saved: Group }>} The group the server answers, and the one it stored
     */
    async function create(body) {
        const response = await fetch(`${baseUrl}/groups/create`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        expect(response.status).toBe(200);
        const answer = await response.json();
        const saved = JSON.parse(fs.readFileSync(path.join(groupsDir, `${answer.id}.json`), 'utf8'));
        return { answer, saved };
    }

    test('keeps "Hide Muted Member Sprites" as the editor sends it', async () => {
        for (const hideMutedSprites of [true, false]) {
            const { answer, saved } = await create({ name: 'Group', hideMutedSprites });
            expect(answer.hideMutedSprites).toBe(hideMutedSprites);
            expect(saved.hideMutedSprites).toBe(hideMutedSprites);
        }
    });

    test('adds no value when the field is not sent', async () => {
        const { answer, saved } = await create({ name: 'Group' });
        expect(answer).not.toHaveProperty('hideMutedSprites');
        expect(saved).not.toHaveProperty('hideMutedSprites');
    });

    test('the group list counts chats with numeric IDs in the size and last activity', async () => {
        const chats = ['older', 1650000000001];
        const { answer } = await create({ name: 'Old Crew', chats });
        const older = path.join(groupChats, 'older.jsonl');
        const latest = path.join(groupChats, '1650000000001.jsonl');
        fs.writeFileSync(older, '{"mes":"Hello"}');
        fs.writeFileSync(latest, '{"mes":"Hi"}');
        fs.utimesSync(older, 1700000000, 1700000000);
        fs.utimesSync(latest, 1700000100, 1700000100);

        const response = await fetch(`${baseUrl}/groups/all`, { method: 'POST' });
        expect(response.status).toBe(200);
        expect(await response.json()).toContainEqual(
            expect.objectContaining({
                id: answer.id,
                chats,
                chat_size: fs.statSync(older).size + fs.statSync(latest).size,
                date_last_chat: fs.statSync(latest).mtimeMs,
            }),
        );
    });
});
