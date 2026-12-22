import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '../util/e2e-fixtures.js';
import { restoreGoldenData } from './golden-utils.js';
import { openGoldenApp, openChat, expandMacros, runScript, scriptingRegistry } from './legacy-actions.js';

/**
 * Record each registration once, distinguishing core names from names added by built-ins.
 * @param {string[]} enabled
 * @param {string[]} disabled
 */
function inventory(enabled, disabled) {
    expect(enabled).toEqual(expect.arrayContaining(disabled));
    const extra = enabled.filter((name) => !disabled.includes(name));
    return ['[core]', ...disabled, '', '[built-ins]', ...extra, ''].join('\n');
}

for (const modern of [true, false]) {
    const engine = modern ? 'modern' : 'legacy';

    test(`scripting with built-ins enabled and disabled (${engine})`, async ({ page, server, mock }) => {
        await page.route('**/api/sd/**', (route) => route.fulfill({ json: [] }));

        /** @param {string[]} disabled */
        async function launch(disabled) {
            restoreGoldenData(server.dataRoot, mock.url, (s) => {
                s.power_user.experimental_macro_engine = modern;
                s.extension_settings.disabledExtensions = disabled;
            });
            await openGoldenApp(page);
            await openChat(page, { avatar: 'Vela.png' });
            expect(await runScript(page, '/extension-state memory')).toBe(String(!disabled.length));
            expect(await runScript(page, '/setchatvar key=marker 4 | /incchatvar marker')).toBe('5');
            expect(await expandMacros(page, '{{char}}: {{incvar::marker}}')).toBe('Vela: 6');
            expect(await runScript(page, '/getvar marker')).toBe('6');
            // The old engine takes the second colon as part of the text to reverse.
            expect(await expandMacros(page, '{{reverse::abc}}')).toBe(modern ? 'cba' : 'cba:');
            expect(await expandMacros(page, '{{summary}}')).toBe(disabled.length ? '{{summary}}' : '');
            const registry = await scriptingRegistry(page);
            expect(registry.modern).toBe(modern);
            return registry;
        }

        const listFiles = '/data-bank-list source=chat';
        const enabled = await launch([]);
        expect(await runScript(page, listFiles)).toBe('[]');
        await page.goto('about:blank');
        const disabled = await launch(enabled.extensionNames);
        await expect(runScript(page, listFiles)).rejects.toThrow(/Unknown command.*data-bank-list/);
        expect(inventory(enabled.commands, disabled.commands)).toMatchSnapshot('commands.txt');
        expect(inventory(enabled.macros, disabled.macros)).toMatchSnapshot(`macros-${engine}.txt`);
    });
}

test('imported Text Completion settings keep the old macro engine and unedited fields on save', async ({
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
    expect(await expandMacros(page, '{{reverse::abc}}')).toBe('cba:');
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
        power_user: { experimental_macro_engine: false },
    });
    expect(saved()).not.toHaveProperty('textgenerationwebui_settings');
});
