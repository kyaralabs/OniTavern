import { openChat, openNewChat, editMessage, sendMessage, chooseReplyAction, waitForReply } from './actions.ts';
/**
 * Prompt snapshots: for each scenario, the app builds a prompt from the golden user data, sends it through the real
 * server to a mock Chat Completion provider, and the exact request body the provider receives is compared with
 * golden/__snapshots__/<scenario>.json.
 *
 * See golden/README.md for how to update the shared snapshots.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { Page } from '@playwright/test';
import { MockServer } from '../util/mock-server.ts';
import path from 'node:path';
import { getStringHash } from '../../shared/engine/strings.js';
import { test, expect, type WorkerServer } from '../util/e2e-fixtures.ts';
import { readChats } from '../util/chat-steps.ts';
import { REPO_ROOT } from '../util/test-server.ts';
import { restoreGoldenData, type GoldenSettings } from './golden-utils.ts';
const DEFAULT_SETTINGS = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'default/content/settings.json'), 'utf8'));

type Scenario = {
    name: string;
    settings?: (settings: GoldenSettings) => void;
    edit?: string;
    images?: string[];
    requests?: number;
    open: (page: Page) => Promise<void>;
} & ({ message: string } | { action: 'Continue' | 'Impersonate' });

/**
 * Chat Completion settings of a new install: default prompts and their order, default formats.
 */
function useDefaultPrompts(settings: GoldenSettings) {
    const connection = {
        chat_completion_source: settings.oai_settings.chat_completion_source,
        custom_url: settings.oai_settings.custom_url,
        custom_model: settings.oai_settings.custom_model,
        stream_openai: false,
    };
    settings.oai_settings = { ...structuredClone(DEFAULT_SETTINGS.oai_settings), ...connection };
}

const vela = 'Vela - 2025-07-01@09h00m00s';
const mira = 'Mira - 2025-06-01@18h30m00s';
const logbook = 'Mira - long logbook';

async function openVelaPersonas(page: Page) {
    await openChat(page, vela);
    await expect(page.getByRole('article')).toBeVisible();
    await page.getByRole('button', { name: 'Characters', exact: true }).click();
    await page.getByRole('button', { name: 'Your personas' }).click();
    return page.getByRole('dialog', { name: 'Your personas' });
}

async function usePersona(page: Page, name: string) {
    const personas = page.getByRole('dialog', { name: 'Your personas' });
    await personas.getByRole('button', { name: 'Use ' + name, exact: true }).click();
    await expect(personas).toBeHidden();
    await page.getByRole('dialog', { name: 'Characters' }).getByRole('button', { name: 'Close', exact: true }).click();
}

const scenarios: Scenario[] = [
    {
        name: 'plain-chat',
        open: (page) => openNewChat(page, 'Vela'),
        settings: (s) => {
            useDefaultPrompts(s);
            s.power_user.persona_description = '';
            s.power_user.persona_description_position = 9;
            s.extension_settings.note.default = '';
            s.power_user.reasoning.add_to_prompts = false;
        },
        message: 'What are you measuring?',
    },
    {
        name: 'openai-proxy',
        open: (page) => openChat(page, vela),
        settings: (s) => {
            const proxy = { name: 'Harbour', url: s.oai_settings.custom_url, password: 'test' };
            s.proxies.push(proxy);
            s.selected_proxy = proxy;
            Object.assign(s.accountStorage, { ['Proxy_SkipConfirm_' + getStringHash(proxy.url)]: 'true' });
            Object.assign(s.oai_settings, {
                chat_completion_source: 'openai',
                openai_model: 'gpt-5.2',
                reverse_proxy: proxy.url,
                proxy_password: proxy.password,
                custom_url: proxy.url + '/unused',
            });
        },
        message: 'Draw a chart for {{model}}.',
    },
    {
        name: 'character-system-prompt-and-examples',
        open: (page) => openNewChat(page, 'Mira'),
        message: 'Good evening, Mira.',
    },
    {
        name: 'world-info-positions-and-depths',
        open: (page) => openNewChat(page, 'Mira'),
        message:
            'The ferry was cancelled because of the storm. Is the lamp lit? The Gulls are loud. Can I trim the wick?',
    },
    {
        name: 'authors-note-and-chat-history',
        open: (page) => openChat(page, mira),
        // Mira's main chat: author's note in the chat metadata, chat lore, variables, reasoning, tool calls,
        // a hidden message, an image in the old media format, and a character author's note.
        message: 'Show me how, then. Is the barometer still falling?',
    },
    ...['merge', 'merge_tools', 'semi', 'semi_tools', 'strict', 'strict_tools', 'single'].map((mode) => ({
        name: `post-process-${mode}`,
        open: (page: Page) => openChat(page, mira),

        settings(s: GoldenSettings) {
            if (mode.startsWith('strict')) {
                // With no initial user instruction the strict modes insert a placeholder.
                useDefaultPrompts(s);
                s.oai_settings.function_calling = true;
            }
            s.oai_settings.custom_prompt_post_processing = mode;
        },
        message: 'What did the tool say?',
    })),
    {
        name: 'persona-description-at-depth',
        open: async (page) => {
            await openVelaPersonas(page);
            await usePersona(page, 'Wren');
        },
        message: 'Inspection. Is the barometer of the lighthouse accurate?',
    },
    {
        name: 'group-chat',
        open: (page) => openChat(page, '1735689600001'),
        message: 'Is the harbour open today?',
        requests: 2,
    },
    {
        name: 'macros-in-prompts',
        open: (page) => openChat(page, vela),
        message: '{{char}}, tell {{user}} what day it is. The forecast says [[redacted]].',
    },
    {
        name: 'continue-edited-reply',
        open: (page) => openChat(page, vela),
        edit: 'The current is changing.\nIvy: Already?',
        action: 'Continue',
    },
    {
        name: 'continue-with-prefill',
        open: (page) => openChat(page, vela),
        settings: (s) => {
            s.oai_settings.continue_prefill = true;
            s.oai_settings.names_behavior = 1; // Put names in the completion's name field.
        },
        action: 'Continue',
    },
    {
        name: 'impersonate',
        open: (page) => openChat(page, vela),
        action: 'Impersonate',
    },
    {
        name: 'inline-images',
        open: (page) => openChat(page, vela),
        settings: (s) => {
            s.oai_settings.media_inlining = true;
        },
        images: ['user/images/Mira/missing.png', 'user/images/Mira/sketch.png'],
        message: 'Where did you draw this?',
    },
    {
        name: 'preset-reordered-sections',
        open: (page) => openNewChat(page, 'Mira', 'Golden Preset'),
        message: 'Is the lamp lit tonight?',
    },
    {
        name: 'preset-legacy-1.9',
        open: (page) => openChat(page, 'Old Tom - 2023-3-1 @10h 00m 00s 000ms', 'Legacy 1.9'),
        message: 'And the storms, Tom?',
    },
    {
        name: 'history-trimmed-to-context',
        open: (page) => openChat(page, logbook),
        settings: (s) => {
            s.oai_settings.openai_max_context = 1000;
            s.oai_settings.openai_max_tokens = 100;
        },
        message: 'Summarise the last few days for me.',
    },
];

async function generate(page: Page, server: WorkerServer, scenario: Scenario) {
    if (scenario.images) {
        const [{ file, header, messages }] = readChats(server, 'Vela');
        const media = scenario.images.map((url) => ({ type: 'image', url }));
        Object.assign(messages[0].extra, { media_display: 'list', media });
        const lines = [header, ...messages].map((row) => JSON.stringify(row));
        fs.writeFileSync(path.join(server.userDir, 'chats', 'Vela', file), lines.join('\n'));
    }
    await scenario.open(page);
    if (scenario.edit) await editMessage(page.getByRole('article').first(), scenario.edit);
    if ('action' in scenario) await chooseReplyAction(page, scenario.action);
    else await sendMessage(page, scenario.message);
}

function checkPrompt(mock: MockServer, scenario: Scenario) {
    const bodies = mock.generations.map((r) => r.body);
    expect(bodies).toHaveLength(scenario.requests ?? 1);
    expect(JSON.stringify(bodies, null, 4) + '\n').toMatchSnapshot(`${scenario.name}.json`);
}

async function expectPrompt(page: Page, mock: MockServer, scenario: Scenario) {
    await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeHidden();
    await expect(page.getByText('Saving…', { exact: true })).toBeHidden();
    checkPrompt(mock, scenario);
}

test.describe('prompt snapshots', () => {
    for (const scenario of scenarios) {
        test(scenario.name, async ({ page, server, mock }) => {
            restoreGoldenData(server.dataRoot, mock.url, scenario.settings);
            await generate(page, server, scenario);
            await expect.poll(() => mock.generations.length, { timeout: 20_000 }).toBe(scenario.requests ?? 1);
            await expectPrompt(page, mock, scenario);
        });
    }
});

const chooseProfile = async (page: Page) => {
    await page.getByRole('button', { name: 'AI', exact: true }).click();
    const ai = page.getByRole('dialog', { name: 'AI' });
    await ai.getByRole('button', { name: /^Connection / }).click();
    await ai.getByRole('button', { name: /^Profiles / }).click();
    await ai.getByLabel('Connection profile', { exact: true }).selectOption('shore');
    await ai.getByRole('button', { name: 'Use profile', exact: true }).click();
    await expect(ai.getByRole('button', { name: 'Reload profile', exact: true })).toBeVisible();
    await ai.getByRole('button', { name: 'Close', exact: true }).click();
};

test('a connection profile switches from Custom to a saved OpenAI proxy', async ({ page, server, mock }) => {
    const scenario = scenarios.find((entry) => entry.name === 'openai-proxy');
    assert(scenario && 'message' in scenario);
    const profile = { id: 'shore', name: 'Shore', mode: 'cc', api: 'openai', model: 'gpt-5.2', proxy: 'Harbour' };
    restoreGoldenData(server.dataRoot, mock.url, (s) => {
        s.proxies.push({ name: profile.proxy, url: mock.url, password: 'test' });
        Object.assign(s.accountStorage, { ['Proxy_SkipConfirm_' + getStringHash(mock.url)]: 'true' });
        Object.assign(s.extension_settings, { connectionManager: { profiles: [profile] } });
    });
    await page.route('**/api/backends/chat-completions/status', (route) => route.fulfill({ json: { data: [] } }));
    await page.route('**/api/backends/chat-completions/generate', (route) =>
        route.request().postDataJSON().reverse_proxy === mock.url ? route.continue() : route.abort(),
    );
    await openChat(page, vela);
    await chooseProfile(page);
    await sendMessage(page, scenario.message);
    await expect.poll(() => mock.generations.length, { timeout: 20_000 }).toBe(1);
    await waitForReply(page);
    checkPrompt(mock, scenario);
});

test('Custom request overrides and post-processing', async ({ page, server, mock }) => {
    restoreGoldenData(server.dataRoot, mock.url, ({ oai_settings }) => {
        oai_settings.custom_prompt_post_processing = 'single';
        oai_settings.custom_include_body = 'metadata:\n  speaker: {{char}}\n  listener: {{user}}\ntemperature: 0.4';
        oai_settings.custom_exclude_body = '- top_p\n- frequency_penalty';
        oai_settings.custom_include_headers = 'X-Dialogue: {{user}} with {{char}}';
    });
    const requests: object[] = [];
    mock.chatHandler = (body, response, request) => {
        requests.push({ dialogue: request.headers['x-dialogue'], body });
        MockServer.sendJson(response, 200, MockServer.completion('The chart is ready.'));
    };
    await openChat(page, vela);
    await sendMessage(page, 'Is the chart ready?');
    await expect.poll(() => requests.length, { timeout: 20_000 }).toBe(1);
    await waitForReply(page);
    expect(JSON.stringify(requests, null, 4) + '\n').toMatchSnapshot('custom-request.json');
});

test('Prompt Manager restores the recorded order and inspects a marker without sending', async ({
    page,
    server,
    mock,
}) => {
    const scenario = scenarios.find((entry) => entry.name === 'macros-in-prompts');
    assert(scenario && 'message' in scenario);
    restoreGoldenData(server.dataRoot, mock.url, ({ oai_settings }) => {
        const order = oai_settings.prompt_order.find((item) => item.character_id === 100001)?.order;
        assert(order);
        const style = order.find((item) => item.identifier === 'golden-style');
        const persona = order.findIndex((item) => item.identifier === 'personaDescription');
        assert(style && persona >= 0);
        style.enabled = false;
        [order[persona], order[persona + 1]] = [order[persona + 1], order[persona]];
    });
    await openChat(page, vela);
    await expect(page.getByRole('article')).toBeVisible();
    const original = readChats(server, 'Vela');
    await page.getByRole('button', { name: 'AI', exact: true }).click();
    const ai = page.getByRole('dialog', { name: 'AI' });
    const button = (name: string) => ai.getByRole('button', { name, exact: true });
    await ai.getByText('Advanced', { exact: true }).click();
    await button('Prompt Manager').click();
    await button('Move Persona Description up').click();
    await ai.getByRole('checkbox', { name: 'Enable Style' }).check();
    await button('Inspect prompt').click();
    await expect(ai.getByText(/^[1-9]\d* tokens$/)).toBeVisible();
    await button('Edit Persona Description').click();
    await expect(ai.getByText(/Ivy is a cartographer's apprentice/)).toBeVisible();
    await button('Done').click();
    await button('Edit Scene rules').click();
    await expect(ai.getByText(/Scene rules for Vela on 2025-03-14/)).toBeVisible();
    await button('Done').click();
    expect(mock.generations).toHaveLength(0);
    expect(readChats(server, 'Vela')).toEqual(original);

    await button('Save prompts').click();
    await expect(ai.getByText('Prompts saved.', { exact: true })).toBeVisible();
    await button('Close').click();
    await sendMessage(page, scenario.message);
    await expect.poll(() => mock.generations.length, { timeout: 20_000 }).toBe(1);
    await expectPrompt(page, mock, scenario);
});

test('a chat lock overrides the default persona after restoring a profile, switching and reloading', async ({
    page,
    server,
    mock,
}) => {
    restoreGoldenData(server.dataRoot, mock.url, (settings) => {
        // Wren's picture is already on disk. A temporary display name must not block restoring her settings.
        Reflect.deleteProperty(settings.power_user.personas, 'persona-wren.png');
        Reflect.deleteProperty(settings.power_user.persona_descriptions, 'persona-wren.png');
    });
    const personas = await openVelaPersonas(page);
    await personas.getByRole('button', { name: 'Use [Unnamed Persona]' }).click();
    await expect(personas).toBeHidden();
    await page.getByRole('button', { name: 'Your personas' }).click();
    await personas.getByText('Defaults and backups').click();
    await personas.getByLabel('Restore personas').setInputFiles({
        name: 'personas.json',
        mimeType: 'application/json',
        buffer: Buffer.from(
            JSON.stringify({
                personas: { 'persona-wren.png': 'Wren' },
                persona_descriptions: { 'persona-wren.png': { extra: { keep: true } } },
            }),
        ),
    });
    await personas.getByRole('button', { name: 'Edit Wren' }).click();
    await personas.getByLabel('Name', { exact: true }).fill('Rook');
    await personas.getByText('Use for', { exact: true }).click();
    await personas.getByLabel('Lock to this chat').check();
    await personas.getByLabel('Persona lorebook').selectOption({ label: 'Old Atlas' });
    await personas.getByRole('button', { name: 'Save persona' }).click();
    await usePersona(page, 'Ivy');
    await expect(page.getByRole('article')).toContainText('Hold the lantern still, Ivy.');

    await page.reload();
    await expect(page.getByRole('article')).toContainText('Hold the lantern still, Rook.');
    expect(readChats(server, 'Vela')[0].header.chat_metadata).toMatchObject({ persona: 'persona-wren.png' });
    expect(JSON.parse(fs.readFileSync(path.join(server.userDir, 'settings.json'), 'utf8'))).toMatchObject({
        power_user: {
            default_persona: 'persona-ivy.png',
            personas: { 'persona-wren.png': 'Rook' },
            persona_descriptions: { 'persona-wren.png': { lorebook: 'Old Atlas', extra: { keep: true } } },
        },
    });
});

test('a required prompt that cannot fit stops the group queue', async ({ page, server, mock }) => {
    restoreGoldenData(server.dataRoot, mock.url, (s) => {
        s.oai_settings.openai_max_context = 4096;
    });
    await openChat(page, '1735689600001');
    await sendMessage(page, 'word '.repeat(4500));
    await expect(page.getByRole('alert')).toContainText('your latest message');
    await waitForReply(page);
    expect(mock.generations).toHaveLength(0);
});

test('a historical tool exchange stays intact on the only retry', async ({ page, server, mock }) => {
    restoreGoldenData(server.dataRoot, mock.url);
    await openChat(page, mira);
    mock.chatHandler = (_body, res) =>
        MockServer.sendJson(res, 400, { error: { message: 'maximum context length exceeded' } });
    await sendMessage(page, 'Has the tide turned?');
    await expect(page.getByRole('alert')).toContainText('maximum context length exceeded');
    expect(mock.generations).toHaveLength(2);
    const [first, second] = mock.generations.map((r) => r.body?.messages);
    assert(first && second, 'Expected messages in both requests');
    expect(second.length).toBeLessThan(first.length);
    const call = second.findIndex((m) => m.tool_calls);
    expect(call).toBeGreaterThanOrEqual(0);
    assert(second[call].tool_calls);
    expect(second[call + 1].tool_call_id).toBe(second[call].tool_calls[0].id);
    expect(second.at(-1)).toEqual(first.at(-1));
});
