import { test, expect } from '../util/e2e-fixtures.ts';
import { restoreGoldenData } from './golden-utils.ts';
import { openChat, scriptChat } from './actions.ts';
import { probe } from './probe.ts';

test('quiet generation and prompt hooks', async ({ page, server, mock }) => {
    restoreGoldenData(server.dataRoot, mock.url);
    await openChat(page, 'Mira - 2025-06-01@18h30m00s');
    const hooks = await probe(page, 'hooks');
    expect(mock.generations).toHaveLength(1);
    const result = { hooks, request: mock.generations[0].body };
    expect(JSON.stringify(result, null, 4) + '\n').toMatchSnapshot('generation-hooks.json');
});

test('interceptor cancellation and dry run', async ({ page, server, mock }) => {
    restoreGoldenData(server.dataRoot, mock.url);
    await openChat(page, scriptChat);
    const hooks = await probe(page, 'preview');
    expect(mock.generations).toHaveLength(0);
    expect(JSON.stringify(hooks, null, 4) + '\n').toMatchSnapshot('generation-preview.json');
});
