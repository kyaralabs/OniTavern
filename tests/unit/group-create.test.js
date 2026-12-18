import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { router as groupsRouter } from '../../src/endpoints/groups.js';
import { mount } from '../../src/routing.js';
import { listen } from '../util/listen.js';

describe('POST /api/groups/create', () => {
    /** @type {string} */
    let groupsDir;
    /** @type {string} */
    let baseUrl;
    /** @type {() => Promise<void>} */
    let close;

    beforeAll(async () => {
        groupsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-groups-'));
        const app = express();
        app.use(express.json());
        app.use((request, _response, next) => {
            request.user = /** @type {any} */ ({ directories: { groups: groupsDir } });
            next();
        });
        app.use('/groups', mount(groupsRouter));
        ({ url: baseUrl, close } = await listen(app));
    });

    afterAll(async () => {
        await close();
        fs.rmSync(groupsDir, { recursive: true, force: true });
    });

    /**
     * @param {object} body What the group editor sends
     * @returns {Promise<{ answer: any, saved: any }>} The group the server answers, and the one it stored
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
});
