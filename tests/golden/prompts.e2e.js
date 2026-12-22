/**
 * Prompt snapshots: for each scenario, the app builds a prompt from the golden user data, sends it through the real
 * server to a mock Chat Completion provider, and the exact request body the provider receives is compared with
 * golden/__snapshots__/<scenario>.json.
 *
 * See golden/README.md for how to update the shared snapshots.
 */
import fs from 'node:fs';
import { MockServer } from '../util/mock-server.js';
import path from 'node:path';
import { test, expect } from '../util/e2e-fixtures.js';
import { REPO_ROOT } from '../util/test-server.js';
import { restoreGoldenData } from './golden-utils.js';
import { openGoldenAppWithVite } from './vite-prompts.js';
import {
    openGoldenApp,
    openChat,
    message,
    attachImages,
    chooseOption,
    sendMessage,
    waitForGeneration,
    waitForGroupIdle,
    errorNotice,
} from './legacy-actions.js';

const DEFAULT_SETTINGS = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'default/content/settings.json'), 'utf8'));

/**
 * @typedef {object} ScenarioSetup
 * @property {string} name Test name
 * @property {(settings: any) => void} [settings] Changes to the golden settings.json, before the app loads
 * @property {import('./legacy-actions.js').Chat} chat
 * @property {string} [edit] Edit the first message before generation
 * @property {string[]} [images] Images attached to the first message
 * @property {number} [requests] Number of generation requests the message causes (more than one in a group)
 */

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

const vela = { avatar: 'Vela.png', chat: 'Vela - 2025-07-01@09h00m00s' };
const mira = { avatar: 'Mira.png', chat: 'Mira - 2025-06-01@18h30m00s' };
const group = { group: '1735689600000' };

/** @typedef {ScenarioSetup & ({message: string} | {action: 'Continue' | 'Impersonate'})} Scenario */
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
        chat: vela,
        message: 'What are you measuring?',
    },
    {
        name: 'character-system-prompt-and-examples',
        chat: { avatar: 'Mira.png', chat: null },
        message: 'Good evening, Mira.',
    },
    {
        name: 'world-info-positions-and-depths',
        chat: { avatar: 'Mira.png', chat: null },
        message:
            'The ferry was cancelled because of the storm. Is the lamp lit? The Gulls are loud. Can I trim the wick?',
    },
    {
        name: 'authors-note-and-chat-history',
        // Mira's main chat: author's note in the chat metadata, chat lore, variables, reasoning, tool calls,
        // a hidden message, an image in the old media format, and a character author's note.
        chat: mira,
        message: 'Show me how, then. Is the barometer still falling?',
    },
    ...['merge', 'merge_tools', 'semi', 'semi_tools', 'strict', 'strict_tools', 'single'].map((mode) => ({
        name: `post-process-${mode}`,
        /** @param {any} s */
        settings(s) {
            if (mode.startsWith('strict')) {
                // With no initial user instruction the strict modes insert a placeholder.
                useDefaultPrompts(s);
                s.oai_settings.function_calling = true;
            }
            s.oai_settings.custom_prompt_post_processing = mode;
        },
        chat: mira,
        message: 'What did the tool say?',
    })),
    {
        name: 'persona-description-at-depth',
        chat: { ...vela, persona: 'persona-wren.png' },
        message: 'Inspection. Is the barometer of the lighthouse accurate?',
    },
    {
        name: 'group-chat',
        chat: group,
        message: 'Is the harbour open today?',
        requests: 2,
    },
    {
        name: 'macros-in-prompts',
        chat: vela,
        message: '{{char}}, tell {{user}} what day it is. The forecast says [[redacted]].',
    },
    {
        name: 'continue-edited-reply',
        chat: vela,
        edit: 'The current is changing.\nIvy: Already?',
        action: 'Continue',
    },
    {
        name: 'continue-with-prefill',
        settings: (s) => {
            s.oai_settings.continue_prefill = true;
            s.oai_settings.names_behavior = 1; // Put names in the completion's name field.
        },
        chat: vela,
        action: 'Continue',
    },
    {
        name: 'impersonate',
        chat: vela,
        action: 'Impersonate',
    },
    {
        name: 'inline-images',
        settings: (s) => {
            s.oai_settings.media_inlining = true;
        },
        chat: vela,
        images: ['user/images/Mira/missing.png', 'user/images/Mira/sketch.png'],
        message: 'Where did you draw this?',
    },
    {
        name: 'preset-reordered-sections',
        chat: { avatar: 'Mira.png', chat: null, preset: 'Golden Preset' },
        message: 'Is the lamp lit tonight?',
    },
    {
        name: 'preset-legacy-1.9',
        chat: { avatar: 'Old Tom.png', preset: 'Legacy 1.9' },
        message: 'And the storms, Tom?',
    },
    {
        name: 'history-trimmed-to-context',
        settings: (s) => {
            s.oai_settings.openai_max_context = 1000;
            s.oai_settings.openai_max_tokens = 100;
        },
        chat: { avatar: 'Mira.png', chat: 'Mira - long logbook' },
        message: 'Summarise the last few days for me.',
    },
];

/**
 * @param {import('@playwright/test').Page} page
 * @param {MockServer} mock
 * @param {Scenario} scenario
 */
async function generate(page, mock, scenario) {
    await openChat(page, scenario.chat);
    if (scenario.edit) await message(page, 0).edit(scenario.edit);
    if (scenario.images) await attachImages(page, 0, scenario.images);
    mock.requests.length = 0;
    if ('action' in scenario) await chooseOption(page, scenario.action);
    else await sendMessage(page, scenario.message);
}

for (const [mode, open] of Object.entries({ native: openGoldenApp, Vite: openGoldenAppWithVite })) {
    test.describe(`prompt snapshots (${mode})`, () => {
        for (const scenario of scenarios) {
            test(scenario.name, async ({ page, server, mock }) => {
                restoreGoldenData(server.dataRoot, mock.url, scenario.settings);
                await open(page);
                await generate(page, mock, scenario);

                const { requests: expected = 1 } = scenario;
                await expect.poll(() => mock.generations.length, { timeout: 20_000 }).toBe(expected);
                await waitForGeneration(page);

                const bodies = mock.generations.map((r) => r.body);
                expect(bodies).toHaveLength(expected);
                expect(JSON.stringify(bodies, null, 4) + '\n').toMatchSnapshot(`${scenario.name}.json`);
            });
        }
    });
}

test('a required prompt that cannot fit stops the group queue', async ({ page, server, mock }) => {
    restoreGoldenData(server.dataRoot, mock.url, (s) => {
        s.oai_settings.openai_max_context = 4096;
    });
    await openGoldenApp(page);
    await openChat(page, group);
    await sendMessage(page, 'word '.repeat(4500));
    await expect(errorNotice(page, 'your latest message')).toBeVisible();
    await waitForGroupIdle(page);
    expect(mock.generations).toHaveLength(0);
});

test('a historical tool exchange stays intact on the only retry', async ({ page, server, mock }) => {
    restoreGoldenData(server.dataRoot, mock.url);
    await openGoldenApp(page);
    await openChat(page, mira);
    mock.chatHandler = (_body, res) =>
        MockServer.sendJson(res, 400, { error: { message: 'maximum context length exceeded' } });
    await sendMessage(page, 'Has the tide turned?');
    await expect(errorNotice(page, 'Lower the context size')).toBeVisible();
    expect(mock.generations).toHaveLength(2);
    const [first, second] = mock.generations.map((r) => r.body.messages);
    expect(second.length).toBeLessThan(first.length);
    const call = second.findIndex((m) => m.tool_calls);
    expect(call).toBeGreaterThanOrEqual(0);
    expect(second[call + 1].tool_call_id).toBe(second[call].tool_calls[0].id);
    expect(second.at(-1)).toEqual(first.at(-1));
});
