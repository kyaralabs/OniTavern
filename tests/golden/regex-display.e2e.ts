import fs from 'node:fs';
import path from 'node:path';
import golden from '../fixtures/golden-data/default-user/settings.json' with { type: 'json' };
import { expect, test } from '../util/e2e-fixtures.ts';
import expected from './__snapshots__/regex-behavior.json' with { type: 'json' };
import { restoreGoldenData } from './golden-utils.ts';
import { editPreviewMessage, openPreviewChat, sendPreviewMessage } from './preview-actions.ts';

test('regex display depth and edits (Svelte)', async ({ page, server, mock }) => {
    const global = {
        ...golden.extension_settings.regex[0],
        id: 'global',
        scriptName: 'Global',
        findRegex: '/lantern[\\w-]*/g',
        replaceString: '{{match}}-global',
        promptOnly: false,
    };
    restoreGoldenData(server.dataRoot, mock.url, (settings) => {
        const scripts = settings.extension_settings.regex;
        scripts.push(
            {
                ...scripts[0],
                id: 'depth',
                scriptName: 'Depth one',
                findRegex: '/(.+)/g',
                replaceString: '$1 (depth one)',
                markdownOnly: true,
                minDepth: 1,
                maxDepth: 1,
            },
            global,
        );
        Object.assign(settings.extension_settings, {
            character_allowed_regex: ['Mira.png'],
            preset_allowed_regex: { openai: ['Golden Preset'] },
        });
    });
    // Supply the same approved scripts as prepareRegexScripts without changing
    // the character file shared by the following golden scenarios.
    const file = path.join(server.userDir, 'OpenAI Settings', 'Golden Preset.json');
    const preset = JSON.parse(fs.readFileSync(file, 'utf8'));
    preset.extensions = {
        regex_scripts: [
            { ...global, id: 'preset', scriptName: 'Preset', replaceString: '$0-preset', runOnEdit: false },
        ],
    };
    fs.writeFileSync(file, JSON.stringify(preset));
    await page.route('**/api/characters/get', async (route) => {
        const response = await route.fetch();
        const card = await response.json();
        if (card.avatar === 'Mira.png')
            card.data.extensions.regex_scripts = [
                { ...global, id: 'card', scriptName: 'Card', replaceString: '$0-card' },
            ];
        await route.fulfill({ response, json: card });
    });

    await openPreviewChat(page, 'Mira - 2025-06-01@18h30m00s', 'Golden Preset');
    const rows = page.getByRole('article');
    for (const [i, text] of expected.displayed.entries())
        await expect(rows.nth(5 + i).locator('.message-text')).toHaveText(text);
    await editPreviewMessage(rows.nth(7), 'Keep the lantern lit.');
    await expect(rows.nth(7).locator('.message-text')).toHaveText(expected.edited);
    await sendPreviewMessage(page, 'Where is the lantern?');
    await expect.poll(() => mock.generations.map((r) => r.body)).toEqual(expected.requests);
});
