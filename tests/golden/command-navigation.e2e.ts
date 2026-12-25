import { chatRow } from '../../shared/contracts/responses.ts';
import { readChats } from '../journeys/journey-utils.ts';
import { expect, test, type WorkerServer } from '../util/e2e-fixtures.ts';
import { omitPreviewVariable, restoreGoldenData } from './golden-utils.ts';
import { executeScript, openScriptChat, scriptHosts, scriptChat } from './vite-prompts.ts';

const scenarios = {
    navigation: [
        '/let course North',
        '/getchatname | /setvar key=source',
        '/checkpoint-create mesId=0 North sea | /setvar key=created',
        '/checkpoint-list | /setvar key=links',
        '/checkpoint-get 0 | /setvar key=name',
        '/forcesave',
        '/checkpoint-go 0',
        '/checkpoint-parent | /setvar key=parent',
        '/setvar key=destination {{var::course}}',
        '/forcesave',
        '/checkpoint-exit',
        '/getchatname | /setvar key=finished',
    ],
    lore: [
        '/getglobalbooks | /setvar key=global',
        '/getcharbook type=all | /setvar key=books',
        '/getchatbook name="Logbook" | /setvar key=book',
        '/createentry file=Logbook key=sea Calm today. | /setvar key=id',
        '/setentryfield file=Logbook uid=0 field=key sea,lighthouse',
        '/getentryfield file=Logbook field=key 0 | /setvar key=keys',
        '/findentry file=Logbook lighthouse | /setvar key=found',
        '/setentryfield file=Logbook uid=0 field=sticky 3',
        '/wi-set-timed-effect file=Logbook uid=0 effect=sticky on',
        '/wi-get-timed-effect file=Logbook effect=sticky format=number 0 | /setvar key=duration',
        '/world silent=true state=on Logbook',
        '/getglobalbooks | /setvar key=finished',
    ],
    utilities: [
        '/extension-exists Regex | /setvar key=exists',
        '/extension-disable reload=false regex | /setvar key=disabled',
        '/extension-state regex | /setvar key=state',
        '/extension-toggle reload=false state=on regex',
        '/pass {{hasExtension::regex}} | /setvar key=enabled',
        '/count | /setvar key=finished',
    ],
};

function results(server: WorkerServer) {
    return readChats(server, 'Vela')
        .filter(({ file }) => file === 'North sea.jsonl' || file === scriptChat + '.jsonl')
        .map(({ file, header }) => {
            const { variables, world_info, main_chat } = chatRow.parse(header).chat_metadata ?? {};
            return { file, variables, world_info, main_chat };
        });
}

for (const [mode, open] of Object.entries(scriptHosts)) {
    for (const [name, lines] of Object.entries(scenarios)) {
        test(`saved ${name} command results (${mode})`, async ({ page, server, mock }) => {
            restoreGoldenData(server.dataRoot, mock.url, omitPreviewVariable);
            await openScriptChat(page, open);
            const script = lines.join(' || ');
            await executeScript(page, !open, script);
            await expect.poll(() => results(server).at(-1)?.variables).toHaveProperty('finished');
            expect(JSON.stringify(results(server), null, 4) + '\n').toMatchSnapshot(`command-${name}.json`);
        });
    }
}

test('a failed save stops a chat switch and retry only writes the original chat', async ({ page, server, mock }) => {
    restoreGoldenData(server.dataRoot, mock.url, omitPreviewVariable);
    await openScriptChat(page, null);
    await page.route('**/api/chats/save', (route) => route.fulfill({ status: 500 }), { times: 1 });
    await executeScript(page, true, '/send In the harbour || /newchat || /send Out at sea');
    const retry = page.getByRole('button', { name: 'Retry save' });
    await expect(retry).toBeVisible();
    const saved = page.waitForResponse('**/api/chats/save');
    await retry.click();
    expect((await saved).ok()).toBe(true);
    const chats = readChats(server, 'Vela');
    expect(chats.map((chat) => chat.file)).toEqual([scriptChat + '.jsonl']);
    expect(chats[0].messages.slice(1).map((row) => row.mes)).toEqual(['In the harbour']);
});
