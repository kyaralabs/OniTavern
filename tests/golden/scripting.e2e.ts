import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '../util/e2e-fixtures.ts';
import { restoreGoldenData } from './golden-utils.ts';
import {
    openGoldenApp,
    openChat,
    expandMacros,
    sendMessage,
    waitForGroupIdle,
    runScript,
    scriptingRegistry,
    readMacroBehavior,
    prepareRegexScripts,
    message,
    waitForGeneration,
} from './legacy-actions.js';
import { openGoldenAppWithVite } from './vite-prompts.ts';

/**
 * Record each registration once, distinguishing core names from names added by built-ins.
 */
function inventory(enabled: string[], disabled: string[]) {
    expect(enabled).toEqual(expect.arrayContaining(disabled));
    const extra = enabled.filter((name) => !disabled.includes(name));
    return ['[core]', ...disabled, '', '[built-ins]', ...extra, ''].join('\n');
}

for (const [mode, load] of Object.entries({ native: openGoldenApp, Vite: openGoldenAppWithVite })) {
    test.describe(`scripting (${mode})`, () => {
        test('regex consent, hidden message depth, edits and prompt order', async ({ page, server, mock }) => {
            restoreGoldenData(server.dataRoot, mock.url, (s) => {
                const scripts = s.extension_settings.regex;
                scripts.push({
                    ...scripts[0],
                    id: 'depth',
                    scriptName: 'Depth one',
                    findRegex: '/(.+)/g',
                    replaceString: '$1 (depth one)',
                    markdownOnly: true,
                    promptOnly: true,
                    minDepth: 1,
                    maxDepth: 1,
                });
            });
            await load(page);
            await openChat(page, { avatar: 'Mira.png', chat: 'Mira - 2025-06-01@18h30m00s', preset: 'Golden Preset' });
            // Message 6 is hidden. It and message 5 both have one visible message after them.
            const displayed = await Promise.all([5, 6, 7].map((id) => message(page, id).text.innerText()));
            const scripts = await prepareRegexScripts(page);
            const manual = await runScript(page, '/regex name=Card lantern');
            await message(page, 7).edit('Keep the lantern lit.');
            const edited = await message(page, 7).text.innerText();
            await sendMessage(page, 'Where is the lantern?');
            await expect.poll(() => mock.generations.length).toBe(1);
            await waitForGeneration(page);
            const requests = mock.generations.map((r) => r.body);
            const result = { displayed, scripts, manual, edited, requests };
            expect(JSON.stringify(result, null, 4) + '\n').toMatchSnapshot('regex-behavior.json');
        });

        test('macro registration, seeded picks, variable changes and warnings', async ({ page, server, mock }) => {
            restoreGoldenData(server.dataRoot, mock.url);
            await load(page);
            await openChat(page, { avatar: 'Vela.png', chat: 'Vela - 2025-07-01@09h00m00s' });
            const result = await readMacroBehavior(page);
            expect(JSON.stringify(result, null, 4) + '\n').toMatchSnapshot('macro-behavior.json');
        });

        test('scripting with built-ins enabled and disabled', async ({ page, server, mock }) => {
            await page.route('**/api/sd/**', (route) => route.fulfill({ json: [] }));

            async function launch(disabled: string[]) {
                restoreGoldenData(server.dataRoot, mock.url, (s) => {
                    s.extension_settings.disabledExtensions = disabled;
                });
                await load(page);
                await openChat(page, { avatar: 'Vela.png' });
                expect(await runScript(page, '/extension-state memory')).toBe(String(!disabled.length));
                expect(await runScript(page, '/setchatvar key=marker 4 | /incchatvar marker')).toBe('5');
                expect(await expandMacros(page, '{{char}}: {{incvar::marker}}')).toBe('Vela: 6');
                expect(await runScript(page, '/getvar marker')).toBe('6');

                expect(await expandMacros(page, '{{reverse::abc}}')).toBe('cba');
                expect(await expandMacros(page, '{{summary}}')).toBe(disabled.length ? '{{summary}}' : '');
                return scriptingRegistry(page);
            }

            const listFiles = '/data-bank-list source=chat';
            const enabled = await launch([]);
            expect(await runScript(page, listFiles)).toBe('[]');
            await page.goto('about:blank');
            const disabled = await launch(enabled.extensionNames);
            await expect(runScript(page, listFiles)).rejects.toThrow(/Unknown command.*data-bank-list/);
            expect(inventory(enabled.commands, disabled.commands)).toMatchSnapshot('commands.txt');
            expect(inventory(enabled.macros, disabled.macros)).toMatchSnapshot('macros-modern.txt');
        });

        test('card and group macros expand with the current speaker', async ({ page, server, mock }) => {
            restoreGoldenData(server.dataRoot, mock.url, (s) => {
                const main = s.oai_settings.prompts.find((p) => p.identifier === 'main');
                assert(main, 'Missing the main prompt in the golden preset');
                main.content = '{{char}} speaks to {{notChar}}.';
            });
            await load(page);
            await openChat(page, { avatar: 'Mira.png', chat: null });
            const instruction = 'Keep replies under eighty words. {{original}}';
            expect(await expandMacros(page, '{{charJailbreak}}')).toBe(instruction);
            expect(await expandMacros(page, '{{charInstruction}}')).toBe(instruction);
            expect(await expandMacros(page, '{{time_utc+2}} / {{time::utc+2}}')).toBe('5:09 PM / 5:09 PM');

            await openChat(page, { group: '1735689600000' });
            await runScript(page, '/member-disable Cora');
            expect(await expandMacros(page, '{{group}} / {{groupNotMuted}}')).toBe('Bram, Cora / Bram');
            await sendMessage(page, 'Is the harbour open today?');
            await expect.poll(() => mock.generations.length, { timeout: 20_000 }).toBe(1);
            await waitForGroupIdle(page);
            expect(mock.generations[0].body?.messages?.[0].content).toBe('Bram speaks to Cora, Ivy.');
        });
    });
}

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
    await openGoldenApp(page);
    expect(await expandMacros(page, '{{reverse::abc}}')).toBe('cba');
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
