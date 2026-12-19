/**
 * Prompt snapshots: for each scenario, the app builds a prompt from the golden user data, sends it through the real
 * server to a mock Chat Completion provider, and the exact request body the provider receives is compared with
 * golden/__snapshots__/<scenario>.json.
 *
 * To accept a change on purpose: npx playwright test --project golden --update-snapshots, then review the diff.
 * See golden/README.md.
 */
import fs from 'node:fs';
import { MockServer } from '../util/mock-server.js';
import path from 'node:path';
import { test, expect } from '../util/e2e-fixtures.js';
import { REPO_ROOT } from '../util/test-server.js';
import { openCharacter, openGoldenApp, restoreGoldenData, sendMessage } from './golden-utils.js';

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

test.describe('prompt snapshots', () => {
    for (const scenario of scenarios) {
        test(scenario.name, async ({ page, server, mock }) => {
            restoreGoldenData(server.dataRoot, mock.url, scenario.settings);
            await openGoldenApp(page);
            await scenario.setup(page);

            mock.requests.length = 0;
            await sendMessage(page, scenario.message);

            const { requests: expected = 1 } = scenario;
            await expect.poll(() => mock.generations.length, { timeout: 20_000 }).toBe(expected);
            await page.waitForFunction(() => document.body.dataset.generating === undefined);

            const bodies = mock.generations.map((r) => r.body);
            expect(bodies).toHaveLength(expected);
            expect(JSON.stringify(bodies, null, 4) + '\n').toMatchSnapshot(`${scenario.name}.json`);
        });
    }
});

test('a required prompt that cannot fit stops the group queue', async ({ page, server, mock }) => {
    restoreGoldenData(server.dataRoot, mock.url, (s) => {
        s.oai_settings.openai_max_context = 4096;
    });
    await openGoldenApp(page);
    await page.evaluate(async () => {
        const { openGroupById } = await import('/scripts/group-chats.js');
        await openGroupById('1735689600000');
    });
    await sendMessage(page, 'word '.repeat(4500));
    await expect(page.locator('.toast-error').filter({ hasText: 'your latest message' })).toBeVisible();
    await page.waitForFunction(async () => !(await import('/scripts/group-chats.js')).is_group_generating);
    await expect(page.locator('#send_but')).toBeVisible();
    expect(mock.generations).toHaveLength(0);
});

test('a historical tool exchange stays intact on the only retry', async ({ page, server, mock }) => {
    restoreGoldenData(server.dataRoot, mock.url);
    await openGoldenApp(page);
    await openCharacter(page, 'Mira.png', 'Mira - 2025-06-01@18h30m00s');
    mock.chatHandler = (_body, res) =>
        MockServer.sendJson(res, 400, { error: { message: 'maximum context length exceeded' } });
    await sendMessage(page, 'Has the tide turned?');
    await expect(page.locator('.toast-error').filter({ hasText: 'Lower the context size' })).toBeVisible();
    expect(mock.generations).toHaveLength(2);
    const [first, second] = mock.generations.map((r) => r.body.messages);
    expect(second.length).toBeLessThan(first.length);
    const call = second.findIndex((m) => m.tool_calls);
    expect(call).toBeGreaterThanOrEqual(0);
    expect(second[call + 1].tool_call_id).toBe(second[call].tool_calls[0].id);
    expect(second.at(-1)).toEqual(first.at(-1));
});
