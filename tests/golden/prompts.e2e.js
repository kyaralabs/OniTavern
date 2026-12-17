/**
 * Prompt snapshots: for each scenario, the app builds a prompt from the golden user data, sends it through the real
 * server to a mock Chat Completion provider, and the exact request body the provider receives is compared with
 * golden/__snapshots__/<scenario>.json.
 *
 * To accept a change on purpose: npx playwright test --project golden --update-snapshots, then review the diff.
 * See golden/README.md.
 */
import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { MockServer } from '../util/mock-server.js';
import { REPO_ROOT } from '../util/test-server.js';
import { GOLDEN_DATA_ROOT } from '../playwright.config.js';
import { FIXED_NOW, MOCK_PORT, openApp, restoreGoldenData, sendMessage } from './golden-utils.js';

const DEFAULT_SETTINGS = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'default/content/settings.json'), 'utf8'));

/**
 * @typedef {object} Scenario
 * @property {string} name Snapshot name
 * @property {(settings: any) => void} [settings] Changes to the golden settings.json, before the app loads
 * @property {(page: import('@playwright/test').Page) => Promise<void>} setup Opens the chat, in the loaded app
 * @property {string} message Message sent by the user
 * @property {number} [requests] Number of generation requests the message causes (more than one in a group)
 */

/**
 * Opens a character, then one of its chats, or a new chat if `chat` is null.
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar Character file name
 * @param {string|null} [chat] Chat file name without extension. The character's last chat if undefined.
 */
async function openCharacter(page, avatar, chat) {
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

/**
 * Applies a Chat Completion preset like picking it in the preset list does.
 * @param {import('@playwright/test').Page} page
 * @param {string} name Preset name
 */
async function selectPreset(page, name) {
    await page.evaluate(async (name) => {
        const select = $('#settings_preset_openai');
        const value = select
            .find('option')
            .filter((_, x) => x.textContent === name)
            .val();
        if (value === undefined) throw new Error(`Preset ${name} is not loaded`);
        select.val(value).trigger('change');
        const { oai_settings } = await import('/scripts/openai.js');
        const deadline = Date.now() + 10_000;
        while (oai_settings.preset_settings_openai !== name && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
    }, name);
}

/**
 * Chat Completion settings of a new install: default prompts and their order, default formats.
 * @param {any} settings Settings to change
 */
function useDefaultPrompts(settings) {
    const connection = {
        chat_completion_source: settings.oai_settings.chat_completion_source,
        custom_url: settings.oai_settings.custom_url,
        custom_model: settings.oai_settings.custom_model,
        stream_openai: false,
    };
    settings.oai_settings = { ...structuredClone(DEFAULT_SETTINGS.oai_settings), ...connection };
}

/** @type {Scenario[]} */
const scenarios = [
    {
        name: 'plain-chat',
        settings: (s) => {
            useDefaultPrompts(s);
            s.power_user.persona_description = '';
            s.power_user.persona_description_position = 9;
            s.extension_settings.note.default = '';
            s.power_user.reasoning.add_to_prompts = false;
        },
        setup: (page) => openCharacter(page, 'Vela.png', 'Vela - 2025-07-01@09h00m00s'),
        message: 'What are you measuring?',
    },
    {
        name: 'character-system-prompt-and-examples',
        setup: (page) => openCharacter(page, 'Mira.png', null),
        message: 'Good evening, Mira.',
    },
    {
        name: 'world-info-positions-and-depths',
        setup: (page) => openCharacter(page, 'Mira.png', null),
        message:
            'The ferry was cancelled because of the storm. Is the lamp lit? The Gulls are loud. Can I trim the wick?',
    },
    {
        name: 'authors-note-and-chat-history',
        // Mira's main chat: author's note in the chat metadata, chat lore, variables, reasoning, tool calls,
        // a hidden message, an image in the old media format, and a character author's note.
        setup: (page) => openCharacter(page, 'Mira.png', 'Mira - 2025-06-01@18h30m00s'),
        message: 'Show me how, then. Is the barometer still falling?',
    },
    {
        name: 'persona-description-at-depth',
        setup: async (page) => {
            // Opening a chat selects the default persona (Ivy), so switch to Wren after it.
            await openCharacter(page, 'Vela.png', 'Vela - 2025-07-01@09h00m00s');
            await page.evaluate(async () => {
                const { setUserAvatar } = await import('/scripts/personas.js');
                await setUserAvatar('persona-wren.png', { toastPersonaNameChange: false });
            });
        },
        message: 'Inspection. Is the barometer of the lighthouse accurate?',
    },
    {
        name: 'group-chat',
        setup: (page) =>
            page.evaluate(async () => {
                const { openGroupById } = await import('/scripts/group-chats.js');
                await openGroupById('1735689600000');
            }),
        message: 'Is the harbour open today?',
        requests: 2,
    },
    {
        name: 'macros-in-prompts',
        setup: (page) => openCharacter(page, 'Vela.png', 'Vela - 2025-07-01@09h00m00s'),
        message: '{{char}}, tell {{user}} what day it is. The forecast says [[redacted]].',
    },
    {
        name: 'preset-reordered-sections',
        setup: async (page) => {
            await selectPreset(page, 'Golden Preset');
            await openCharacter(page, 'Mira.png', null);
        },
        message: 'Is the lamp lit tonight?',
    },
    {
        name: 'preset-legacy-1.9',
        setup: async (page) => {
            await selectPreset(page, 'Legacy 1.9');
            await openCharacter(page, 'Old Tom.png');
        },
        message: 'And the storms, Tom?',
    },
    {
        name: 'history-trimmed-to-context',
        settings: (s) => {
            s.oai_settings.openai_max_context = 1000;
            s.oai_settings.openai_max_tokens = 100;
        },
        setup: (page) => openCharacter(page, 'Mira.png', 'Mira - long logbook'),
        message: 'Summarise the last few days for me.',
    },
];

/** Whether a request received by the mock provider asks for a generation. */
const isGeneration = (r) => r.method === 'POST' && r.url === '/v1/chat/completions';

test.describe('prompt snapshots', () => {
    // One at a time, since the scenarios share a server and its data, but a failure does not stop the next ones.
    test.describe.configure({ mode: 'default' });

    const mock = new MockServer({ port: MOCK_PORT });

    test.beforeAll(async () => {
        await mock.start();
    });

    test.afterAll(async () => {
        await mock.stop();
    });

    for (const scenario of scenarios) {
        test(scenario.name, async ({ page }) => {
            restoreGoldenData(GOLDEN_DATA_ROOT, scenario.settings);
            await openApp(page);
            await scenario.setup(page);

            mock.requests.length = 0;
            await sendMessage(page, scenario.message);

            const { requests: expected = 1 } = scenario;
            await expect.poll(() => mock.requests.filter(isGeneration).length, { timeout: 20_000 }).toBe(expected);
            await page.waitForFunction(() => document.body.dataset.generating === undefined);

            const bodies = mock.requests.filter(isGeneration).map((r) => r.body);
            expect(bodies).toHaveLength(expected);
            expect(JSON.stringify(bodies, null, 4) + '\n').toMatchSnapshot(`${scenario.name}.json`);
        });
    }

    test('the page clock starts at the fixed time', async ({ page }) => {
        restoreGoldenData(GOLDEN_DATA_ROOT);
        await openApp(page);
        const elapsed = (await page.evaluate(() => Date.now())) - Date.parse(FIXED_NOW);
        expect(elapsed).toBeGreaterThanOrEqual(0);
        expect(elapsed).toBeLessThan(60_000);
    });
});
