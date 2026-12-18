import fs from 'node:fs';
import path from 'node:path';
import { test, expect, openApp } from '../util/e2e-fixtures.js';

/**
 * Text to speech must keep its queued lines and its voice map with the provider they were made for: none of them may
 * reach a provider chosen later, and the provider chosen last must end up loaded. No real provider is called: the
 * voice requests are answered in the page.
 */

const SILENCE = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'public', 'sounds', 'silence.mp3'));

/**
 * Saves the TTS settings, with Seraphina's voice for each provider, and a connection that sends nothing anywhere.
 * @param {import('../util/e2e-fixtures.js').WorkerServer} server
 * @param {object} tts TTS settings
 * @param {boolean} stream Whether replies are streamed
 */
function saveSettings(server, tts, stream) {
    server.changeSettings((settings) => {
        settings.main_api = 'openai';
        settings.oai_settings.stream_openai = stream;
        settings.power_user.auto_connect = false;
        settings.extension_settings.memory.promptInterval = 0;
        settings.extension_settings.disabledExtensions = ['stable-diffusion'];
        settings.extension_settings.tts = { enabled: true, auto_generation: true, ...tts };
    });
}

/** @param {string} voice */
const voiceMap = (voice) => ({ voiceMap: { Seraphina: voice, '[Default Voice]': voice } });

/**
 * Records the voice requests, as [path, text], and answers them with silence once `hold` lets them through.
 * @param {import('@playwright/test').Page} page
 * @param {(request: string[]) => Promise<void>} [hold] Waited for before answering a request
 */
async function recordVoiceRequests(page, hold = async () => {}) {
    /** @type {string[][]} */
    const requests = [];
    await page.route('**/generate-voice', async (route) => {
        const body = route.request().postDataJSON();
        const request = [new URL(route.request().url()).pathname, body.text ?? body.input];
        requests.push(request);
        await hold(request);
        await route.fulfill({ status: 200, body: SILENCE, contentType: 'audio/mpeg' });
    });
    return requests;
}

/**
 * Opens Seraphina's chat. Her first rendered message only tells TTS which chat it is in.
 * @param {import('@playwright/test').Page} page
 */
async function openSeraphina(page) {
    await openApp(page);
    await page.evaluate(async () => {
        const { characters, selectCharacterById } = await import('/script.js');
        await selectCharacterById(characters.findIndex((character) => character.name === 'Seraphina'));
    });
    await addMessage(page, 'First line, for the chat to be known');
}

/**
 * Adds a message from Seraphina, as a reply does, for automatic narration.
 * @param {import('@playwright/test').Page} page
 * @param {string} text
 */
async function addMessage(page, text) {
    await page.evaluate(async (mes) => {
        const { chat, eventSource, event_types } = await import('/script.js');
        const id = chat.push({ name: 'Seraphina', is_user: false, is_system: false, mes, extra: {} }) - 1;
        await eventSource.emit(event_types.CHARACTER_MESSAGE_RENDERED, id);
    }, text);
}

/**
 * Chooses a provider in the TTS settings.
 * @param {import('@playwright/test').Page} page
 * @param {string} provider
 */
async function selectProvider(page, provider) {
    await page.locator('#tts_provider').evaluate((select, value) => {
        /** @type {HTMLSelectElement} */ (select).value = value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
    }, provider);
}

test.describe('TTS provider switch', () => {
    test('None narrates nothing, and the next provider reads only what comes after it', async ({ page, server }) => {
        // System is gone: these settings switch to None as they load. Streaming narrates by paragraph.
        saveSettings(
            server,
            { currentProvider: 'System', periodic_auto_generation: true, OpenAI: voiceMap('Alloy') },
            true,
        );
        const requests = await recordVoiceRequests(page);
        const errors = [];
        page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));

        await openSeraphina(page);
        await expect(page.locator('#tts_provider')).toHaveValue('');
        await addMessage(page, 'Written under None');
        await selectProvider(page, 'OpenAI');
        await expect(page.locator('#tts_voicemap_char_Seraphina_voice')).toHaveValue('Alloy');
        await addMessage(page, 'Written under OpenAI');

        await expect.poll(() => requests.length).toBeGreaterThan(0);
        await expect(page.locator('#tts_media_control')).toHaveClass(/fa-circle-play/);
        expect(requests).toEqual([['/api/openai/generate-voice', 'Written under OpenAI']]);
        expect(errors.filter((error) => error.includes('voicemap'))).toEqual([]);
    });

    test('a line still being generated for the old provider does not hold up the new one', async ({ page, server }) => {
        saveSettings(
            server,
            { currentProvider: 'OpenAI Compatible', 'OpenAI Compatible': voiceMap('alloy'), OpenAI: voiceMap('Alloy') },
            false,
        );
        /** @type {() => void} */
        let answerOldProvider = () => {};
        const oldProviderAnswered = new Promise((resolve) => (answerOldProvider = () => resolve(undefined)));
        const requests = await recordVoiceRequests(page, async ([pathname]) => {
            if (pathname === '/api/openai/custom/generate-voice') {
                await oldProviderAnswered;
            }
        });

        // Her greeting is narrated as the chat opens, and held while the lines after it queue up.
        await openSeraphina(page);
        await expect.poll(() => requests.length).toBe(1);
        await addMessage(page, 'Queued for the old provider');
        await selectProvider(page, 'OpenAI');
        await expect(page.locator('#tts_voicemap_char_Seraphina_voice')).toHaveValue('Alloy');
        answerOldProvider();
        await addMessage(page, 'Written under OpenAI');

        await expect.poll(() => requests.length).toBe(2);
        await expect(page.locator('#tts_media_control')).toHaveClass(/fa-circle-play/);
        expect(requests[0][0]).toBe('/api/openai/custom/generate-voice');
        expect(requests[1]).toEqual(['/api/openai/generate-voice', 'Written under OpenAI']);
    });

    test('the provider chosen while another loads its voices gets its saved voices', async ({ page, server }) => {
        saveSettings(server, { currentProvider: '', ElevenLabs: voiceMap('Oliver'), OpenAI: voiceMap('Alloy') }, false);
        /** @type {() => void} */
        let answerVoices = () => {};
        const voicesAnswered = new Promise((resolve) => (answerVoices = () => resolve(undefined)));
        let voiceListRequests = 0;
        await page.route('**/api/speech/elevenlabs/voices', async (route) => {
            // ElevenLabs asks for its voices as it loads its settings, then for the voice map.
            if (++voiceListRequests === 2) {
                await voicesAnswered;
            }
            await route.fulfill({ json: { voices: [{ voice_id: 'oliver', name: 'Oliver' }] } });
        });
        const requests = await recordVoiceRequests(page);

        await openSeraphina(page);
        await selectProvider(page, 'ElevenLabs');
        await expect.poll(() => voiceListRequests).toBe(2);
        await selectProvider(page, 'OpenAI');

        // OpenAI does not wait for the voices of ElevenLabs.
        await expect(page.locator('#tts_status')).toHaveText('TTS Provider Loaded');
        await expect(page.locator('#tts_voicemap_char_Seraphina_voice')).toHaveValue('Alloy');
        answerVoices();
        await addMessage(page, 'Written under OpenAI');
        await expect.poll(() => requests).toEqual([['/api/openai/generate-voice', 'Written under OpenAI']]);
    });
});
