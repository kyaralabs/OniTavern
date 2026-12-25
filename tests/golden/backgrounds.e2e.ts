import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chatRow } from '../../shared/contracts/responses.ts';
import { replyInTurn } from '../journeys/journey-utils.ts';
import { expect, test } from '../util/e2e-fixtures.ts';
import { omitPreviewVariable, restoreGoldenData } from './golden-utils.ts';
import { executeScript, openScriptChat, scriptChat, scriptHosts } from './vite-prompts.ts';

const script = [
    '/bg | /setvar key=before',
    '/background beacon | /setvar key=selected',
    '/bg | /setvar key=global',
    '/bglock | /setvar key=locked',
    '/bg cove',
    '/background | /setvar key=whileLocked',
    '/bgcol | /setvar key=generated',
    '/theme | /setvar key=fromLock',
    '/unlockbg | /setvar key=unlocked',
    '/bg user/images/Mira/sketch.png',
    '/bgcol || /theme | /setvar key=fromChat',
    '/lockbg || /bgcol || /theme | /setvar key=fromGlobal',
    '/bgcol name=Harbour bg="Beacon Hill.png"',
    '/bgcol name=Harbour bg=missing.png | /setvar key=duplicate',
    '/bgcol name=Harbour force=true bg=Moon_Cove.png',
    '/theme | /setvar key=overwritten',
    '/bgunlock || /bgauto | /setvar key=automatic',
    '/bg | /setvar key=after',
    '/lockbg || /autobg | /setvar key=last',
    '/forcesave',
].join(' || ');

// Golden workers keep the backgrounds folder and its metadata index between tests.
function seedBackgrounds(userDir: string) {
    const index = join(userDir, 'image-metadata.json');
    const original = existsSync(index) ? readFileSync(index) : undefined;
    const beacon = join(userDir, 'backgrounds', 'Beacon Hill.png');
    const cove = join(userDir, 'backgrounds', 'Moon_Cove.png');
    copyFileSync(join(userDir, 'characters', 'Vela.png'), beacon);
    copyFileSync(join(userDir, 'characters', 'Wren.png'), cove);
    return () => {
        rmSync(beacon, { force: true });
        rmSync(cove, { force: true });
        if (original) writeFileSync(index, original);
        else rmSync(index, { force: true });
    };
}

for (const [mode, open] of Object.entries(scriptHosts)) {
    test(`background selection, chat locks, generated themes and AI requests (${mode})`, async ({
        page,
        server,
        mock,
    }) => {
        restoreGoldenData(server.dataRoot, mock.url, (settings) => {
            omitPreviewVariable(settings);
            // /bgcol reads the current image immediately, before a CSS transition can finish.
            settings.power_user.reduced_motion = true;
        });
        const { userDir } = server;
        const file = join(userDir, 'chats', 'Vela', scriptChat + '.jsonl');
        const rows = readFileSync(file, 'utf8').split('\n');
        const header = JSON.parse(rows[0]);
        header.chat_metadata.chat_backgrounds = ['user/images/Mira/sketch.png'];
        rows[0] = JSON.stringify(header);
        writeFileSync(file, rows.join('\n'));

        const restore = seedBackgrounds(userDir);
        try {
            await openScriptChat(page, open);
            replyInTurn(mock, ['Moon_Cove', 'The location for this scene is Beacon Hill.']);
            await executeScript(page, !open, script);
            const saved = () => chatRow.parse(JSON.parse(readFileSync(file, 'utf8').split('\n', 1)[0])).chat_metadata;
            await expect.poll(() => saved()?.variables).toHaveProperty('last');
            const { variables, custom_background, chat_backgrounds } = saved() ?? {};
            const fileTheme: Record<string, unknown> = JSON.parse(
                readFileSync(join(userDir, 'themes', 'Harbour.json'), 'utf8'),
            );
            const theme = Object.fromEntries(
                Object.keys(fileTheme)
                    .sort()
                    .map((key) => [key, fileTheme[key]]),
            );
            const requests = mock.generations.map((request) => request.body);
            expect(requests).toHaveLength(2);
            const result = { variables, custom_background, chat_backgrounds, theme, requests };
            expect(JSON.stringify(result, null, 4) + '\n').toMatchSnapshot('command-backgrounds.json');
        } finally {
            restore();
        }
    });
}
