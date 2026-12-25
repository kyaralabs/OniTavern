import { join } from 'node:path';
import { replyInTurn } from '../journeys/journey-utils.ts';
import { expect, test } from '../util/e2e-fixtures.ts';
import { omitPreviewVariable, restoreGoldenData, savedVariables } from './golden-utils.ts';
import { executeScript, openScriptChat, scriptChat, scriptHosts } from './vite-prompts.ts';

for (const [mode, open] of Object.entries(scriptHosts)) {
    test(`image prefixes and expression macros in scripts and prompts (${mode})`, async ({ page, server, mock }) => {
        restoreGoldenData(server.dataRoot, mock.url, (settings) => {
            omitPreviewVariable(settings);
            settings.extension_settings.disabledExtensions = [];
            Object.assign(settings.extension_settings, {
                sd: {
                    source: 'horde',
                    character_prompts: { Vela: 'sea mist' },
                    character_negative_prompts: { Vela: 'sunlight' },
                },
                expressions: { api: 99, fallback_expression: 'calm', custom: ['sailing', 'joy', 'calm'] },
            });
            settings.power_user.user_prompt_bias =
                'Draw {{charPrefix}}, avoid {{charNegativePrefix}}. Mood: {{defaultExpression}}.';
        });
        await openScriptChat(page, open);
        replyInTurn(mock, ['A foggy morning.']);
        await executeScript(
            page,
            !open,
            [
                '/setvar key=labels {{availableExpressions}}',
                '/setvar key=mood {{defaultExpression}} [{{lastExpression}}] [{{lastExpression::{{char}}}}]',
                '/gen What does {{charPrefix}} look like without {{charNegativePrefix}}? | /setvar key=answer',
            ].join(' || '),
        );
        const variables = () => savedVariables(join(server.userDir, 'chats/Vela', scriptChat + '.jsonl'));
        await expect.poll(variables).toHaveProperty('answer');
        const result = { variables: variables(), requests: mock.generations.map((r) => r.body) };
        expect(JSON.stringify(result, null, 4) + '\n').toMatchSnapshot('media-macros.json');
    });
}
