import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chatRow } from '../../shared/contracts/responses.ts';
import { readChats } from '../journeys/journey-utils.ts';
import { expect, test } from '../util/e2e-fixtures.ts';
import { omitPreviewVariable, restoreGoldenData } from './golden-utils.ts';
import { executeScript, openScriptChat, scriptHosts } from './vite-prompts.ts';

const script = [
    '/qr 0 | /setvar key=index',
    '/run sky=stars Signal | /setvar key=named',
    '/:Keep.Signal | /setvar key=fallback',
    '/import from=Library flag as wave mark | /:wave | /setvar key=imported',
    '/:mark | /setvar key=second',
    '/qr-presetadd before=true Flare',
    '/qr-presetupdate inject=true Flare',
    '/qr-create set=Flare label=One icon=fa-star showlabel=true title="A flare" hidden=true bot=true /pass light',
    '/qr-create set=Flare label=Two /pass smoke',
    '/qr-contextadd set=Flare label=One chain=true Keep',
    '/qr-get set=Flare id=2 | /setvar key=created',
    '/qr-contextdel set=Flare id=2 Keep',
    '/qr-update set=Flare id=2 newlabel=First hidden=false user=true /pass bright',
    '/qr-get set=Flare label=First | /setvar key=updated',
    '/qr-contextadd set=Flare id=2 Keep',
    '/qr-contextclear set=Flare First',
    '/qr-delete set=Flare Two',
    '/qr-list Flare | /setvar key=remaining',
    '/qr-set-on visible=false Flare',
    '/qr-set-list global | /setvar key=global',
    '/qr-set Flare',
    '/qr-chat-set-on visible=false Flare',
    '/qr-chat-set Keep',
    '/qr-chat-set-off Keep',
    '/qr-set-list chat | /setvar key=local',
    '/run First | /setvar key=finished',
].join(' || ');

for (const [mode, open] of Object.entries(scriptHosts)) {
    test(`Quick Reply arguments, imports, aliases, context and assignments (${mode})`, async ({
        page,
        server,
        mock,
    }) => {
        restoreGoldenData(server.dataRoot, mock.url, (settings) => {
            omitPreviewVariable(settings);
            Object.assign(settings.extension_settings, {
                quickReplyV2: { isEnabled: true, config: { setList: [{ set: 'Keep', isVisible: false }] } },
            });
        });
        writeFileSync(
            join(server.userDir, 'QuickReplies', 'Keep.json'),
            JSON.stringify({
                version: 2,
                name: 'Keep',
                qrList: [
                    { id: 1, label: 'Signal', message: '/qr-arg sky quiet night | /pass {{arg::sky}} near {{char}}' },
                    { id: 2, label: 'Library', message: '/let flag {: /pass high :} | /var key=mark {: /pass low :}' },
                ],
            }),
        );
        await openScriptChat(page, open);
        await executeScript(page, !open, script);
        const saved = () => chatRow.parse(readChats(server, 'Vela')[0].header).chat_metadata;
        await expect.poll(() => saved()?.variables).toHaveProperty('finished');
        const { variables, quickReply } = saved() ?? {};
        expect(JSON.stringify({ variables, quickReply }, null, 4) + '\n').toMatchSnapshot('command-quick-replies.json');
    });
}
