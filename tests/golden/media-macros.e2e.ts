import { openChat, executeScript, scriptChat } from './actions.ts';
import { join } from 'node:path';
import { replyInTurn } from '../util/chat-steps.ts';
import { expect, test } from '../util/e2e-fixtures.ts';
import { omitSceneRules, restoreGoldenData, savedVariables } from './golden-utils.ts';

test('image prefixes and expression macros in scripts and prompts', async ({ page, server, mock }) => {
    restoreGoldenData(server.dataRoot, mock.url, (settings) => {
        omitSceneRules(settings);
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
    await openChat(page, scriptChat);
    replyInTurn(mock, ['A foggy morning.']);
    await executeScript(
        page,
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
