import { openChat, executeScript, scriptChat } from './actions.ts';
import { chatRow } from '../../shared/contracts/responses.ts';
import type { RegexScript } from '../../shared/engine/regex.ts';
import { readChats } from '../util/chat-steps.ts';
import { expect, test } from '../util/e2e-fixtures.ts';
import { omitSceneRules, restoreGoldenData } from './golden-utils.ts';

const tide: RegexScript = {
    id: 'tide',
    scriptName: 'Marée',
    findRegex: '/sea (\\w+)/gi',
    replaceString: 'tide: $1',
    trimStrings: [],
    placement: [],
    disabled: false,
    markdownOnly: false,
    promptOnly: false,
    runOnEdit: false,
    substituteRegex: 0,
    minDepth: null,
    maxDepth: null,
};

const script = [
    '/regex-preset | /setvar key=initial',
    '/regex-state MAREE | /setvar key=enabled',
    '/pass Sea rising | /regex name=marée | /setvar key=replaced',
    '/regex name=maree Sea rising | /setvar key=noMatch',
    '/forcesave',
    '/regex-toggle quiet=true state=off maree | /setvar key=disabled',
    '/regex-state MARÉE | /setvar key=state',
    '/regex name=Marée Sea falling | /setvar key=unchanged',
    '/forcesave',
    '/regex-toggle quiet=true Marée | /setvar key=toggled',
    '/regex-state maree | /setvar key=restored',
    '/forcesave',
    '/regex-preset calme | /setvar key=selected',
    '/regex-preset | /setvar key=current',
    '/regex-preset quiet=true missing | /setvar key=missing',
    '/regex-state Marée | /setvar key=finished',
].join(' || ');

test('regex command names, pipe, toggles and preset selection', async ({ page, server, mock }) => {
    restoreGoldenData(server.dataRoot, mock.url, (settings) => {
        omitSceneRules(settings);
        settings.extension_settings.regex = [tide];
        Object.assign(settings.extension_settings, {
            regex_presets: [
                { id: 'active', name: 'Courant', global: [{ id: tide.id }], isSelected: true },
                { id: 'still', name: 'Calme', global: [] },
            ],
        });
    });
    await openChat(page, scriptChat);
    await executeScript(page, script);
    const saved = () => chatRow.parse(readChats(server, 'Vela')[0].header).chat_metadata?.variables;
    await expect.poll(saved).toHaveProperty('finished');
    expect(JSON.stringify(saved(), null, 4) + '\n').toMatchSnapshot('command-regex.json');
});
