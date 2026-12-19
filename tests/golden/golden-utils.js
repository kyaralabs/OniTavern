import fs from 'node:fs';
import path from 'node:path';
import { openApp } from '../util/e2e-fixtures.js';
import { REPO_ROOT } from '../util/test-server.js';

/**
 * The time at which the page's clock starts, on every load. Macros such as {{isodate}} and the dates of new
 * messages depend on it. The clock keeps running from there, because a frozen clock stops every debounced function
 * (lodash compares Date.now() with the time of the last call); a test stays well within the first minute.
 */
export const FIXED_NOW = '2025-03-14T15:09:00.000Z';

/**
 * Chat Completion settings that send requests to the mock provider.
 * @param {string} mockUrl URL of the mock provider's API
 */
const mockConnection = (mockUrl) => ({
    chat_completion_source: 'custom',
    custom_url: mockUrl,
    custom_model: 'golden-model',
    stream_openai: false,
});

const GOLDEN_USER = path.join(REPO_ROOT, 'tests', 'fixtures', 'golden-data', 'default-user');

/** Folders and files that the app changes while it runs, and that each test restores. */
const RESTORED = ['chats', 'group chats', 'groups', 'worlds', 'OpenAI Settings', 'QuickReplies', 'User Avatars'];

/**
 * Restores the user data that a previous test may have changed, and writes the settings for the next one:
 * the golden settings.json, connected to the mock provider, with the given changes.
 *
 * The copy restored is the one the server started with, after its startup migrations: the first call saves it
 * next to the data root.
 * @param {string} dataRoot Data root of the golden server
 * @param {string} mockUrl URL of the mock provider's API
 * @param {(settings: any) => void} [changeSettings] Changes to the settings
 */
export function restoreGoldenData(dataRoot, mockUrl, changeSettings) {
    const userDir = path.join(dataRoot, 'default-user');
    const pristine = path.join(dataRoot, 'pristine-user');

    if (!fs.existsSync(pristine)) {
        for (const name of RESTORED) {
            fs.cpSync(path.join(userDir, name), path.join(pristine, name), { recursive: true });
        }
    }

    for (const name of RESTORED) {
        fs.rmSync(path.join(userDir, name), { recursive: true, force: true });
        fs.cpSync(path.join(pristine, name), path.join(userDir, name), { recursive: true });
    }

    // Presets carry their connection too: point it at the mock provider.
    const presets = path.join(userDir, 'OpenAI Settings');
    for (const file of fs.readdirSync(presets)) {
        const preset = JSON.parse(fs.readFileSync(path.join(presets, file), 'utf8'));
        if ('custom_url' in preset) {
            Object.assign(preset, mockConnection(mockUrl));
            fs.writeFileSync(path.join(presets, file), JSON.stringify(preset, null, 4));
        }
    }

    const settings = JSON.parse(fs.readFileSync(path.join(GOLDEN_USER, 'settings.json'), 'utf8'));
    // The golden settings select Text Completion, which OniTavern migrates on load. The prompt tests use the
    // Chat Completion settings directly, connected to the mock provider.
    settings.main_api = 'openai';
    Object.assign(settings.oai_settings, mockConnection(mockUrl));
    settings.power_user.auto_connect = true;
    // Auto-swipe has no retry limit, and the mock's echoed replies can trip its filter: it would regenerate forever.
    settings.power_user.auto_swipe = false;
    // The summarize extension would send its own request once a chat is long enough, racing the one under test.
    settings.extension_settings.memory.promptInterval = 0;
    // Image generation would poll a Stable Diffusion server that is not there, and fill the log with errors.
    settings.extension_settings.disabledExtensions = ['stable-diffusion'];
    changeSettings?.(settings);
    fs.writeFileSync(path.join(userDir, 'settings.json'), JSON.stringify(settings, null, 4));
}

/**
 * Opens the app with a clock that starts at FIXED_NOW, and a seeded Math.random, and waits until it has loaded.
 * @param {import('@playwright/test').Page} page
 */
export async function openGoldenApp(page) {
    await page.clock.setSystemTime(new Date(FIXED_NOW));
    await page.addInitScript(() => {
        // mulberry32: the same sequence on every run
        let seed = 0x2f6b9a1d;
        Math.random = () => {
            seed = (seed + 0x6d2b79f5) | 0;
            let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    });
    await openApp(page);
    await page.waitForFunction(
        () => document.querySelectorAll('#rm_print_characters_block .character_select').length > 0,
    );
    await page.waitForFunction(() => window['SillyTavern'].getContext().onlineStatus !== 'no_connection');
}

/**
 * Sends a message from the input box, like the user does.
 * @param {import('@playwright/test').Page} page
 * @param {string} text Message
 */
export async function sendMessage(page, text) {
    await page.locator('#send_textarea').fill(text);
    await page.locator('#send_but').click();
}

/**
 * Opens a character, then one of its chats, or a new chat if `chat` is null.
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar Character file name
 * @param {string|null} [chat] Chat file name without extension. The character's last chat if undefined.
 */
export async function openCharacter(page, avatar, chat) {
    await page.evaluate(
        async ({ avatar, chat }) => {
            const script = await import('/script.js');
            const id = script.characters.findIndex((x) => x.avatar === avatar);
            if (id < 0) throw new Error(`Character ${avatar} is not loaded`);
            await script.selectCharacterById(id);
            if (chat === null) {
                await script.doNewChat();
            } else if (chat !== undefined) {
                await script.openCharacterChat(chat);
            }
        },
        { avatar, chat },
    );
}
