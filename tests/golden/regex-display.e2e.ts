import { probe } from './probe.ts';
import { openChat, editMessage, sendMessage, waitForReply } from './actions.ts';
import fs from 'node:fs';
import path from 'node:path';
import golden from '../fixtures/golden-data/default-user/settings.json' with { type: 'json' };
import { expect, test } from '../util/e2e-fixtures.ts';
import { restoreGoldenData } from './golden-utils.ts';

test('regex consent, hidden message depth, edits and prompt order', async ({ page, server, mock }) => {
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
    // Supply the same approved scripts as the manual command without changing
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

    await openChat(page, 'Mira - 2025-06-01@18h30m00s', 'Golden Preset');
    const rows = page.getByRole('article');
    const message = (index: number) => rows.nth(index).locator('.message-text');
    // Message 6 is hidden. It and message 5 both have one visible message after them.
    // The page displays the saved text while loading the regex scripts.
    for (const index of [5, 6]) await expect(message(index)).toContainText('(depth one)');
    const displayed = await Promise.all([5, 6, 7].map((index) => message(index).innerText()));
    const { scripts, manual } = await probe(page, 'regexScripts');
    await editMessage(rows.nth(7), 'Keep the lantern lit.');
    await expect(message(7)).toContainText('Keep the lantern');
    const edited = await message(7).innerText();
    await sendMessage(page, 'Where is the lantern?');
    await expect.poll(() => mock.generations.length).toBe(1);
    await waitForReply(page);
    const requests = mock.generations.map((request) => request.body);
    const result = { displayed, scripts, manual, edited, requests };
    expect(JSON.stringify(result, null, 4) + '\n').toMatchSnapshot('regex-behavior.json');
});
