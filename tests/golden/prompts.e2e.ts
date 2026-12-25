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
import { test, expect, ignoreSettingsSaves, type WorkerServer } from '../util/e2e-fixtures.ts';
import { readChats } from '../journeys/journey-utils.ts';
import { REPO_ROOT } from '../util/test-server.ts';
import { restoreGoldenData, type GoldenSettings } from './golden-utils.ts';
import { openGoldenAppWithVite } from './vite-prompts.ts';
import {
    chooseReplyAction,
    editPreviewMessage,
    openNewPreviewChat,
    openPreviewChat,
    sendPreviewMessage,
} from './preview-actions.ts';
import {
    openGoldenApp,
    openChat,
    message,
    attachImages,
    chooseOption,
    runScript,
    sendMessage,
    waitForGeneration,
    waitForGroupIdle,
    errorNotice,
} from './legacy-actions.js';

const DEFAULT_SETTINGS = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'default/content/settings.json'), 'utf8'));

type Scenario = {
    name: string;
    settings?: (settings: GoldenSettings) => void;
    chat: import('./legacy-actions.js').Chat;
    edit?: string;
    images?: string[];
    requests?: number;
    preview?: (page: Page) => Promise<void>;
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

const vela = { avatar: 'Vela.png', chat: 'Vela - 2025-07-01@09h00m00s' };
const mira = { avatar: 'Mira.png', chat: 'Mira - 2025-06-01@18h30m00s' };
const logbook = { avatar: 'Mira.png', chat: 'Mira - long logbook' };
const group = { group: '1735689600000' };

async function openVelaPersonas(page: Page) {
    await openPreviewChat(page, vela.chat);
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
        preview: (page) => openNewPreviewChat(page, 'Vela'),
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
        name: 'openai-proxy',
        preview: (page) => openPreviewChat(page, vela.chat),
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
        chat: vela,
        message: 'Draw a chart for {{model}}.',
    },
    {
        name: 'character-system-prompt-and-examples',
        preview: (page) => openNewPreviewChat(page, 'Mira'),
        chat: { avatar: 'Mira.png', chat: null },
        message: 'Good evening, Mira.',
    },
    {
        name: 'world-info-positions-and-depths',
        preview: (page) => openNewPreviewChat(page, 'Mira'),
        chat: { avatar: 'Mira.png', chat: null },
        message:
            'The ferry was cancelled because of the storm. Is the lamp lit? The Gulls are loud. Can I trim the wick?',
    },
    {
        name: 'authors-note-and-chat-history',
        preview: (page) => openPreviewChat(page, mira.chat),
        // Mira's main chat: author's note in the chat metadata, chat lore, variables, reasoning, tool calls,
        // a hidden message, an image in the old media format, and a character author's note.
        chat: mira,
        message: 'Show me how, then. Is the barometer still falling?',
    },
    ...['merge', 'merge_tools', 'semi', 'semi_tools', 'strict', 'strict_tools', 'single'].map((mode) => ({
        name: `post-process-${mode}`,
        preview: (page: Page) => openPreviewChat(page, mira.chat),

        settings(s: GoldenSettings) {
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
        preview: async (page) => {
            await openVelaPersonas(page);
            await usePersona(page, 'Wren');
        },
        chat: { ...vela, persona: 'persona-wren.png' },
        message: 'Inspection. Is the barometer of the lighthouse accurate?',
    },
    {
        name: 'group-chat',
        preview: (page) => openPreviewChat(page, '1735689600001'),
        chat: group,
        message: 'Is the harbour open today?',
        requests: 2,
    },
    {
        name: 'macros-in-prompts',
        preview: (page) => openPreviewChat(page, vela.chat),
        chat: vela,
        message: '{{char}}, tell {{user}} what day it is. The forecast says [[redacted]].',
    },
    {
        name: 'continue-edited-reply',
        preview: (page) => openPreviewChat(page, vela.chat),
        chat: vela,
        edit: 'The current is changing.\nIvy: Already?',
        action: 'Continue',
    },
    {
        name: 'continue-with-prefill',
        preview: (page) => openPreviewChat(page, vela.chat),
        settings: (s) => {
            s.oai_settings.continue_prefill = true;
            s.oai_settings.names_behavior = 1; // Put names in the completion's name field.
        },
        chat: vela,
        action: 'Continue',
    },
    {
        name: 'impersonate',
        preview: (page) => openPreviewChat(page, vela.chat),
        chat: vela,
        action: 'Impersonate',
    },
    {
        name: 'inline-images',
        preview: (page) => openPreviewChat(page, vela.chat),
        settings: (s) => {
            s.oai_settings.media_inlining = true;
        },
        chat: vela,
        images: ['user/images/Mira/missing.png', 'user/images/Mira/sketch.png'],
        message: 'Where did you draw this?',
    },
    {
        name: 'preset-reordered-sections',
        preview: (page) => openNewPreviewChat(page, 'Mira', 'Golden Preset'),
        chat: { avatar: 'Mira.png', chat: null, preset: 'Golden Preset' },
        message: 'Is the lamp lit tonight?',
    },
    {
        name: 'preset-legacy-1.9',
        preview: (page) => openPreviewChat(page, 'Old Tom - 2023-3-1 @10h 00m 00s 000ms', 'Legacy 1.9'),
        chat: { avatar: 'Old Tom.png', preset: 'Legacy 1.9' },
        message: 'And the storms, Tom?',
    },
    {
        name: 'history-trimmed-to-context',
        preview: (page) => openPreviewChat(page, logbook.chat),
        settings: (s) => {
            s.oai_settings.openai_max_context = 1000;
            s.oai_settings.openai_max_tokens = 100;
        },
        chat: logbook,
        message: 'Summarise the last few days for me.',
    },
];

async function generate(page: Page, mock: MockServer, scenario: Scenario) {
    await openChat(page, scenario.chat);
    if (scenario.edit) await message(page, 0).edit(scenario.edit);
    if (scenario.images) await attachImages(page, 0, scenario.images);
    mock.requests.length = 0;
    if ('action' in scenario) await chooseOption(page, scenario.action);
    else await sendMessage(page, scenario.message);
}

async function generatePreview(page: Page, server: WorkerServer, scenario: Scenario) {
    assert(scenario.preview);
    if (scenario.images) {
        // Give Vela's saved greeting the same list that attachImages adds in the current interface.
        const [{ file, header, messages }] = readChats(server, 'Vela');
        const media = scenario.images.map((url) => ({ type: 'image', url }));
        Object.assign(messages[0].extra, { media_display: 'list', media });
        const lines = [header, ...messages].map((row) => JSON.stringify(row));
        fs.writeFileSync(path.join(server.userDir, 'chats', 'Vela', file), lines.join('\n'));
    }
    await scenario.preview(page);
    if (scenario.edit) await editPreviewMessage(page.getByRole('article').first(), scenario.edit);
    if ('action' in scenario) await chooseReplyAction(page, scenario.action);
    else await sendPreviewMessage(page, scenario.message);
}

function checkPrompt(mock: MockServer, scenario: Scenario) {
    const bodies = mock.generations.map((r) => r.body);
    expect(bodies).toHaveLength(scenario.requests ?? 1);
    expect(JSON.stringify(bodies, null, 4) + '\n').toMatchSnapshot(`${scenario.name}.json`);
}

async function expectPreviewPrompt(page: Page, mock: MockServer, scenario: Scenario) {
    await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeHidden();
    await expect(page.getByText('Saving…', { exact: true })).toBeHidden();
    checkPrompt(mock, scenario);
}

for (const [mode, open] of Object.entries({ native: openGoldenApp, Vite: openGoldenAppWithVite })) {
    test.describe(`prompt snapshots (${mode})`, () => {
        for (const scenario of scenarios) {
            test(scenario.name, async ({ page, server, mock }) => {
                restoreGoldenData(server.dataRoot, mock.url, scenario.settings);
                await ignoreSettingsSaves(page);
                await open(page);
                await generate(page, mock, scenario);

                await expect.poll(() => mock.generations.length, { timeout: 20_000 }).toBe(scenario.requests ?? 1);
                await waitForGeneration(page);
                checkPrompt(mock, scenario);
            });
        }
    });
}

test.describe('prompt snapshots (/next)', () => {
    for (const scenario of scenarios) {
        if (!scenario.preview) continue;

        test(scenario.name, async ({ page, server, mock }) => {
            restoreGoldenData(server.dataRoot, mock.url, scenario.settings);
            await generatePreview(page, server, scenario);
            await expect.poll(() => mock.generations.length, { timeout: 20_000 }).toBe(scenario.requests ?? 1);
            await expectPreviewPrompt(page, mock, scenario);
        });
    }
});

for (const [mode, open] of Object.entries({ native: openGoldenApp, Vite: openGoldenAppWithVite, '/next': null })) {
    const openVela = open
        ? async (page: Page) => {
              await ignoreSettingsSaves(page);
              await open(page);
              await openChat(page, vela);
          }
        : (page: Page) => openPreviewChat(page, vela.chat);
    const send = open ? sendMessage : sendPreviewMessage;
    const wait = open
        ? waitForGeneration
        : (page: Page) => expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeHidden();

    const chooseProfile = open
        ? async (page: Page) => expect(await runScript(page, '/profile Shore')).toBe('Shore')
        : async (page: Page) => {
              await page.getByRole('button', { name: 'AI', exact: true }).click();
              const ai = page.getByRole('dialog', { name: 'AI' });
              await ai.getByRole('button', { name: /^Connection / }).click();
              await ai.getByRole('button', { name: /^Profiles / }).click();
              await ai.getByLabel('Connection profile', { exact: true }).selectOption('shore');
              await ai.getByRole('button', { name: 'Use profile', exact: true }).click();
              await expect(ai.getByRole('button', { name: 'Reload profile', exact: true })).toBeVisible();
              await ai.getByRole('button', { name: 'Close', exact: true }).click();
          };

    test(`a connection profile switches from Custom to a saved OpenAI proxy (${mode})`, async ({
        page,
        server,
        mock,
    }) => {
        const scenario = scenarios.find((entry) => entry.name === 'openai-proxy');
        assert(scenario && 'message' in scenario);
        const profile = { id: 'shore', name: 'Shore', mode: 'cc', api: 'openai', model: 'gpt-5.2', proxy: 'Harbour' };
        restoreGoldenData(server.dataRoot, mock.url, (s) => {
            s.proxies.push({ name: profile.proxy, url: mock.url, password: 'test' });
            Object.assign(s.accountStorage, { ['Proxy_SkipConfirm_' + getStringHash(mock.url)]: 'true' });
            Object.assign(s.extension_settings, { connectionManager: { profiles: [profile] } });
        });
        // The current page checks the new source before applying the profile's proxy.
        await page.route('**/api/backends/chat-completions/status', (route) => route.fulfill({ json: { data: [] } }));
        await page.route('**/api/backends/chat-completions/generate', (route) =>
            route.request().postDataJSON().reverse_proxy === mock.url ? route.continue() : route.abort(),
        );
        await openVela(page);
        await chooseProfile(page);
        await send(page, scenario.message);
        await expect.poll(() => mock.generations.length, { timeout: 20_000 }).toBe(1);
        await wait(page);
        checkPrompt(mock, scenario);
    });

    test(`Custom request overrides and post-processing (${mode})`, async ({ page, server, mock }) => {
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
        await openVela(page);
        await send(page, 'Is the chart ready?');
        await expect.poll(() => requests.length, { timeout: 20_000 }).toBe(1);
        await wait(page);
        expect(JSON.stringify(requests, null, 4) + '\n').toMatchSnapshot('custom-request.json');
    });
}

test('Prompt Manager restores the recorded order and inspects a marker without sending (/next)', async ({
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
    await openPreviewChat(page, vela.chat);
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
    await sendPreviewMessage(page, scenario.message);
    await expect.poll(() => mock.generations.length, { timeout: 20_000 }).toBe(1);
    await expectPreviewPrompt(page, mock, scenario);
});

test('a chat lock overrides the default persona after restoring a profile, switching and reloading (/next)', async ({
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
    const [first, second] = mock.generations.map((r) => r.body?.messages);
    assert(first && second, 'Expected messages in both requests');
    expect(second.length).toBeLessThan(first.length);
    const call = second.findIndex((m) => m.tool_calls);
    expect(call).toBeGreaterThanOrEqual(0);
    assert(second[call].tool_calls);
    expect(second[call + 1].tool_call_id).toBe(second[call].tool_calls[0].id);
    expect(second.at(-1)).toEqual(first.at(-1));
});
