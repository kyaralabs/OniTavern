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

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} endpoint
 */
async function speak(page, endpoint) {
    await page.route('**' + endpoint, (route) => route.fulfill({ body: SILENCE, contentType: 'audio/mpeg' }));
    await openApp(page);
    const speech = page.waitForRequest('**' + endpoint);
    await page.evaluate(async () => {
        const { executeSlashCommandsWithOptions } = await import('/scripts/slash-commands.js');
        await executeSlashCommandsWithOptions('/speak voice=Seraphina Hello there');
    });
    const request = await speech;
    expect(request.method()).toBe('POST');
    return request.postDataJSON();
}

test.describe('TTS provider switch', () => {
    test('a removed provider leaves one notice, the other settings and saved voices', async ({ page, server }) => {
        const kept = {
            playback_rate: 1.25,
            skip_codeblocks: true,
            OpenAI: voiceMap('Alloy'),
            ElevenLabs: voiceMap('Oliver'),
        };
        saveSettings(
            server,
            {
                ...kept,
                currentProvider: 'Chatterbox',
                Chatterbox: voiceMap('Alice'),
                AllTalk: voiceMap('voice.wav'),
                XTTSv2: voiceMap('Nova'),
                Azure: voiceMap('Jenny'),
            },
            false,
        );
        await openApp(page);
        await expect(page.locator('#tts_provider')).toHaveValue('');
        await expect(page.locator('.toast').filter({ hasText: 'Chatterbox' })).toHaveCount(1);
        await expect(page.locator('.toast').filter({ hasText: 'Chatterbox' })).toContainText('8004/v1/audio/speech');
        const saved = () =>
            JSON.parse(fs.readFileSync(path.join(server.userDir, 'settings.json'), 'utf8')).extension_settings.tts;
        await expect.poll(saved).toMatchObject({ ...kept, enabled: true, auto_generation: true, currentProvider: '' });
        expect(saved()).not.toHaveProperty('Azure');
        expect(saved()).not.toHaveProperty('Chatterbox');
        expect(saved()).not.toHaveProperty('AllTalk');
        expect(saved()).not.toHaveProperty('XTTSv2');
        await openApp(page);
        await expect(page.locator('.toast').filter({ hasText: 'Chatterbox' })).toHaveCount(0);
    });

    test('/speak uses a named character outside the chat with OpenAI Compatible', async ({ page, server }) => {
        const endpoint = 'http://localhost:9000/v1/audio/speech';
        saveSettings(
            server,
            {
                currentProvider: 'OpenAI Compatible',
                auto_generation: false,
                'OpenAI Compatible': {
                    voiceMap: { Seraphina: 'Alice.wav' },
                    available_voices: ['Alice.wav'],
                    provider_endpoint: endpoint,
                    model: 'local',
                    speed: 1.2,
                },
            },
            false,
        );
        const body = await speak(page, '/api/openai/custom/generate-voice');
        expect(body).toEqual({
            provider_endpoint: endpoint,
            model: 'local',
            input: 'Hello there',
            voice: 'Alice.wav',
            speed: 1.2,
            response_format: 'mp3',
        });
    });

    test('/speak uses the ElevenLabs segment voice when the default is disabled', async ({ page, server }) => {
        saveSettings(
            server,
            {
                currentProvider: 'ElevenLabs',
                auto_generation: false,
                multi_voice_enabled: true,
                ElevenLabs: {
                    voiceMap: { '[Default Voice]': 'disabled', 'Seraphina (Other text)': 'Oliver' },
                    model: 'eleven_multilingual_v2',
                },
            },
            false,
        );
        await page.route('**/api/speech/elevenlabs/voices', (route) =>
            route.fulfill({ json: { voices: [{ voice_id: 'oliver-id', name: 'Oliver' }] } }),
        );
        await page.route('**/api/speech/elevenlabs/history', (route) => route.fulfill({ json: { history: [] } }));
        const body = await speak(page, '/api/speech/elevenlabs/synthesize');
        expect(body).toMatchObject({
            voiceId: 'oliver-id',
            request: { text: 'Hello there', model_id: 'eleven_multilingual_v2' },
        });
    });

    test('unknown and disabled /speak voices leave pending narration alone', async ({ page, server }) => {
        saveSettings(
            server,
            {
                currentProvider: 'OpenAI',
                auto_generation: false,
                multi_voice_enabled: true,
                pass_asterisks: true,
                OpenAI: { voiceMap: { '[Default Voice]': 'disabled', 'Seraphina (Other text)': 'Alloy' } },
            },
            false,
        );
        const requests = await recordVoiceRequests(page);
        await openApp(page);
        await page.evaluate(async () => {
            const { eventSource, event_types } = await import('/script.js');
            eventSource.once(event_types.TTS_AUDIO_READY, ({ text }) => (document.body.dataset.spoken = text));
            const { executeSlashCommandsWithOptions } = await import('/scripts/slash-commands.js');
            await executeSlashCommandsWithOptions(
                '/speak voice=Seraphina First line | /speak voice=Missing Second line | /speak voice=Seraphina *Action*',
            );
        });
        await expect(page.locator('.toast').filter({ hasText: 'Missing' })).toBeVisible();
        await expect(page.locator('.toast').filter({ hasText: 'disabled' })).toBeVisible();
        await expect(page.locator('body')).toHaveAttribute('data-spoken', 'First line');
        expect(requests).toEqual([['/api/openai/generate-voice', 'First line']]);
    });

    test('an unavailable ElevenLabs voice list leaves the provider offline until reload', async ({ page, server }) => {
        const voices = '**/api/speech/elevenlabs/voices';
        saveSettings(server, { currentProvider: 'ElevenLabs' }, false);
        await page.route(voices, (route) => route.fulfill({ status: 503, json: {} }));
        await openApp(page);
        await expect(page.locator('#tts_status')).toContainText('HTTP 503');
        await page.route(voices, (route) => route.fulfill({ json: { voices: [{ name: 'Nova', voice_id: 'nova' }] } }));
        await page.locator('#tts_refresh').dispatchEvent('click');
        await expect(page.locator('#tts_status')).toHaveText('TTS Provider Loaded');
        await expect(page.locator('#tts_voicemap_block select').first()).toContainText('Nova');
    });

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
        const voiceListRequest = page.waitForRequest('**/api/speech/elevenlabs/voices');
        await page.route('**/api/speech/elevenlabs/voices', async (route) => {
            await voicesAnswered;
            await route.fulfill({ json: { voices: [{ voice_id: 'oliver', name: 'Oliver' }] } });
        });
        const requests = await recordVoiceRequests(page);

        await openSeraphina(page);
        await selectProvider(page, 'ElevenLabs');
        await voiceListRequest;
        await selectProvider(page, 'OpenAI');

        // OpenAI does not wait for the voices of ElevenLabs.
        await expect(page.locator('#tts_status')).toHaveText('TTS Provider Loaded');
        await expect(page.locator('#tts_voicemap_char_Seraphina_voice')).toHaveValue('Alloy');
        answerVoices();
        await addMessage(page, 'Written under OpenAI');
        await expect.poll(() => requests).toEqual([['/api/openai/generate-voice', 'Written under OpenAI']]);
    });
});
