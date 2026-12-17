import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, vi, test } from 'vitest';
import { router as speechRouter } from '../../src/endpoints/speech.js';
import { listen } from '../util/listen.js';

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock('node-fetch', () => ({ default: fetchMock }));
vi.mock('../../src/transformers.js', () => ({ getPipeline: vi.fn() }));
vi.mock('../../src/endpoints/secrets.js', () => ({
    readSecret: vi.fn(),
    SECRET_KEYS: {},
}));

describe('Pollinations TTS model aliases', () => {
    /** @type {string} */
    let baseUrl;
    /** @type {() => Promise<void>} */
    let close;

    beforeAll(async () => {
        const app = express();
        app.use(express.json());
        app.use('/speech', speechRouter);
        ({ url: baseUrl, close } = await listen(app));
    });

    afterAll(() => close());

    beforeEach(() => {
        fetchMock.mockReset();
    });

    test.each([undefined, 'openai-audio', 'openai/gpt-audio-mini'])('looks up voices for %s', async (model) => {
        fetchMock.mockResolvedValue({
            ok: true,
            json: async () => [{ name: 'openai/gpt-audio-mini', aliases: ['openai-audio'], voices: ['alloy', 'nova'] }],
        });

        const response = await fetch(`${baseUrl}/speech/pollinations/voices`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model }),
        });

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual(['alloy', 'nova']);
    });

    test('still accepts catalogs without aliases', async () => {
        fetchMock.mockResolvedValue({
            ok: true,
            json: async () => [{ name: 'openai-audio', voices: ['alloy'] }],
        });

        const response = await fetch(`${baseUrl}/speech/pollinations/voices`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{}',
        });

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual(['alloy']);
    });
});
