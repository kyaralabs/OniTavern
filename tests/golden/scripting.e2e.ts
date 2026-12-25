import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '../util/e2e-fixtures.ts';
import { restoreGoldenData } from './golden-utils.ts';
import { openChat, scriptChat, executeScript, sendMessage, waitForReply } from './actions.ts';
import { probe } from './probe.ts';

test('macro registration, seeded picks, variable changes and warnings', async ({ page, server, mock }) => {
    restoreGoldenData(server.dataRoot, mock.url);
    await openChat(page, scriptChat);
    const result = await probe(page, 'macroBehavior');
    expect(JSON.stringify(result, null, 4) + '\n').toMatchSnapshot('macro-behavior.json');
});

test('every command, macro and alias is registered', async ({ page, server, mock }) => {
    restoreGoldenData(server.dataRoot, mock.url, (s) => {
        s.extension_settings.disabledExtensions = [];
    });
    await openChat(page, scriptChat);
    const { commands, macros } = await probe(page, 'inventory');
    expect(commands).toMatchSnapshot('commands.txt');
    expect(macros).toMatchSnapshot('macros-modern.txt');
});

for (const enabled of [true, false]) {
    test('scripting with built-ins ' + (enabled ? 'enabled' : 'disabled'), async ({ page, server, mock }) => {
        restoreGoldenData(server.dataRoot, mock.url, (s) => {
            s.extension_settings.disabledExtensions = enabled ? [] : ['memory', 'attachments'];
        });
        await openChat(page, scriptChat);
        await executeScript(
            page,
            '/extension-state memory | /setchatvar key=state | /setchatvar key=marker 4 | /incchatvar marker | /echo {{getvar::state}} Vela: {{incvar::marker}} {{reverse::abc}} [{{summary}}]',
        );
        await expect(
            page.getByText(enabled ? 'true Vela: 6 cba []' : 'false Vela: 6 cba [{{summary}}]', { exact: true }),
        ).toBeVisible();
        await executeScript(page, '/data-bank-list source=chat | /echo {{pipe}}');
        await expect(page.getByText(enabled ? '[]' : /Enable attachments to use/, { exact: true })).toBeVisible();
    });
}

test('card and group macros expand with the current speaker', async ({ page, server, mock }) => {
    restoreGoldenData(server.dataRoot, mock.url, (s) => {
        const main = s.oai_settings.prompts.find((p) => p.identifier === 'main');
        assert(main, 'Missing the main prompt in the golden preset');
        main.content = '{{char}} speaks to {{notChar}}.';
    });
    await openChat(page, 'Mira - 2025-06-01@18h30m00s');
    const instruction = 'Keep replies under eighty words. {{original}}';
    await executeScript(page, '/echo {{charJailbreak}} = {{charInstruction}} / {{time_utc+2}} / {{time::utc+2}}');
    await expect(
        page.getByText(instruction + ' = ' + instruction + ' / 5:09 PM / 5:09 PM', { exact: true }),
    ).toBeVisible();
    await openChat(page, '1735689600001');
    await executeScript(page, '/member-disable Cora | /echo {{group}} / {{groupNotMuted}}');
    await expect(page.getByText('Bram, Cora / Bram', { exact: true })).toBeVisible();
    await sendMessage(page, 'Is the harbour open today?');
    await expect.poll(() => mock.generations.length, { timeout: 20_000 }).toBe(1);
    await waitForReply(page);
    expect(mock.generations[0].body?.messages?.[0].content).toBe('Bram speaks to Cora, Ivy.');
});

test('imported Text Completion settings drop the old engine switch and keep unedited fields on save', async ({
    page,
    server,
    mock,
}) => {
    restoreGoldenData(server.dataRoot, mock.url, (s) => {
        s.main_api = 'textgenerationwebui';
        s.textgenerationwebui_settings.server_urls.koboldcpp = mock.url;
        s.textgenerationwebui_settings.koboldcpp_model = 'imported-model';
        s.power_user.experimental_macro_engine = false;
        s.oai_settings.custom_url = '';
        s.oai_settings.unedited = { keep: true };
    });
    await openChat(page, scriptChat);
    await executeScript(page, '/setglobalvar key=marker 1 | /echo {{reverse::abc}}');
    await expect(page.getByText('cba', { exact: true })).toBeVisible();
    const saved = () => JSON.parse(fs.readFileSync(path.join(server.userDir, 'settings.json'), 'utf8'));
    await expect.poll(saved).toMatchObject({
        main_api: 'openai',
        oai_settings: {
            chat_completion_source: 'custom',
            custom_url: mock.url,
            custom_model: 'imported-model',
            openai_max_tokens: 350,
            unedited: { keep: true },
        },
        power_user: { stscript: { parser: { flags: { 1: true } } } },
    });
    expect(saved()).not.toHaveProperty('textgenerationwebui_settings');
    expect(saved().power_user).not.toHaveProperty('experimental_macro_engine');
    expect(saved().power_user.stscript.parser.flags).not.toHaveProperty('2');
});
