import { openChat, executeScript, scriptChat } from './actions.ts';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '../util/e2e-fixtures.ts';
import { omitSceneRules, restoreGoldenData, savedVariables } from './golden-utils.ts';

const script = [
    '/theme | /setvar key=before',
    '/custom-css off | /setvar key=off',
    '/theme lighthouse',
    '/theme | /setvar key=selected',
    '/custom-css | /setvar key=after',
    '/custom-css toggle | /setvar key=enabled',
    '/story',
    '/default',
    '/bubbles',
    '/vn | /setvar key=novel',
    '/css-var varname=--beacon north',
    '/css-var to=background varname=--beacon south | /setvar key=background',
    '/forcesave',
].join(' || ');

test('theme selection, custom CSS and temporary variables', async ({ page, server, mock }) => {
    restoreGoldenData(server.dataRoot, mock.url, omitSceneRules);
    const theme = { name: 'Lighthouse at dusk', custom_css: ':root { --tide: rising }' };
    writeFileSync(join(server.userDir, 'themes', theme.name + '.json'), JSON.stringify(theme));
    await openChat(page, scriptChat);
    await executeScript(page, script);
    const file = join(server.userDir, 'chats', 'Vela', scriptChat + '.jsonl');
    const variables = () => savedVariables(file);
    await expect.poll(variables).toHaveProperty('background');
    const value = (selector: string, key: string) =>
        page.locator(selector).evaluate((element, key) => getComputedStyle(element).getPropertyValue(key).trim(), key);
    const css = {
        novel: await page.locator('body.waifuMode').count(),
        bubbles: await page.locator('body.bubblechat').count(),
        tide: await value(':root', '--tide'),
        chat: await value('#chat', '--beacon'),
        background: await value('#bg1', '--beacon'),
    };
    expect(JSON.stringify({ variables: variables(), css }, null, 4) + '\n').toMatchSnapshot('command-appearance.json');
});
