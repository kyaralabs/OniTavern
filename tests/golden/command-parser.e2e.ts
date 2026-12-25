import { test, expect } from '../util/e2e-fixtures.ts';
import { restoreGoldenData } from './golden-utils.ts';
import { openChat, scriptChat } from './actions.ts';
import { probe } from './probe.ts';

test('parser, scopes and closures', async ({ page, server, mock }) => {
    restoreGoldenData(server.dataRoot, mock.url);
    await openChat(page, scriptChat);
    const result = await probe(page, 'parser');
    expect(JSON.stringify(result, null, 4) + '\n').toMatchSnapshot('command-parser.json');
});
