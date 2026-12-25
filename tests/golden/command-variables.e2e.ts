import { test, expect } from '../util/e2e-fixtures.ts';
import { restoreGoldenData } from './golden-utils.ts';
import { openPreviewChat } from './preview-actions.ts';
import { openScriptChat, scriptChat as title, scriptHosts } from './vite-prompts.ts';
const scripts = [
    '/setchatvar key=count 1 | /incchatvar count | /mul count 3 | /setglobalvar key=total',
    '/while left=count rule=lt right=5 {: /incvar count | /if a=count b=4 {: /break done :} :}',
    '/times 3 {: /addglobalvar key=total {{timesIndex}} :} | /return {{getglobalvar::total}}',
    '/setvar key=bag index=0 as=int 7 | /setvar key=bag index=1 as=bool true | /getvar index=0 bag',
    '/let count 9 | /let sum {: n=1 /add count {{var::n}} :} | /:sum n=3 | /var count {{pipe}} | /run sum',
    '/if x=count y=8 else={: /pass {{char}}: {{incvar::count}} :} {: /pass unexpected :}',
    '/if a=on "/incglobalvar total" | /add total count',
    '/pass Sun Moon | /upper | /substr start=4 | /lower | /replace pattern=oo replacer=ee',
    '/match pattern=/([a-z])([0-9])/g a1b2',
    '/test pattern=/vela/i {{char}}',
    '/array-wrap stringify=false 17 | /array-unwrap',
    '/fuzzy list=["down","left","up","right"] he looks up',
    '/fuzzy list=["down","left","up","right"] mode=best threshold=0.5 lef',
    '/reroll-pick 3 || /reroll-pick',
    '/listvar return=object',
];

for (const [mode, open] of Object.entries(scriptHosts)) {
    test(`variable commands, control flow and pipes (${mode})`, async ({ page, server, mock }) => {
        restoreGoldenData(server.dataRoot, mock.url, (settings) => {
            // The old prompt preview can run in the background and write a variable of its own.
            settings.oai_settings.prompts = settings.oai_settings.prompts.filter(
                (p) => p.identifier !== 'golden-scene-rules',
            );
        });
        await openScriptChat(page, open);

        // Read the pipe directly. Appending a capture command changes the scope and /listvar output.
        const result = await page.evaluate(
            async ({ scripts, title, preview }) => {
                const pipes = [];
                if (preview) {
                    const root = '/shared/engine/preview/';
                    const { prepareCommands }: typeof import('../../web/src/commands.ts') = await import(
                        root + 'commands.js'
                    );
                    const { loadMacroContext }: typeof import('../../web/src/solo.ts') = await import(root + 'solo.js');
                    const solo = await loadMacroContext('Vela.png', {}, {});
                    const run = prepareCommands(
                        solo,
                        [],
                        title,
                        async () => {},
                        () => undefined,
                    );
                    for (const script of scripts) pipes.push((await run.execute(script)).pipe);
                    return { pipes, local: solo.metadata.variables, global: run.globals };
                }
                const { executeSlashCommandsWithOptions } = await import('/scripts/slash-commands.js');
                const { chat_metadata } = await import('/script.js');
                const { extension_settings } = await import('/scripts/extensions.js');
                for (const script of scripts) {
                    const result = await executeSlashCommandsWithOptions(script, {
                        handleParserErrors: false,
                        handleExecutionErrors: false,
                    });
                    pipes.push(result.pipe);
                }
                return { pipes, local: chat_metadata.variables, global: extension_settings.variables.global };
            },
            { scripts, title, preview: !open },
        );
        expect(JSON.stringify(result, null, 4) + '\n').toMatchSnapshot('command-variables.json');
    });
}

test('saving script results can retry without repeating a command at /next', async ({ page, server, mock }) => {
    restoreGoldenData(server.dataRoot, mock.url);
    await openPreviewChat(page, title);
    const input = page.getByRole('textbox', { name: 'Message', exact: true });
    await input.fill('/incchatvar turns | /add 2 {{pipe}} | /setglobalvar key=stars');
    await page.route('**/api/settings/save', (route) => route.fulfill({ status: 500 }), { times: 1 });
    const local = page.waitForResponse('**/api/chats/save');
    await page.getByRole('button', { name: 'Run command' }).click();
    expect((await local).ok()).toBe(true);
    await expect(page.getByRole('alert')).toContainText('Global variables');
    const saved = page.waitForResponse('**/api/settings/save');
    await page.getByRole('button', { name: 'Retry save' }).click();
    expect((await saved).ok()).toBe(true);
    await page.reload();
    await input.fill('/listvar');
    await input.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Variables' });
    await expect(dialog).toContainText('turns: 1');
    await expect(dialog).toContainText('stars: 3');
    await dialog.getByRole('button', { name: 'Done' }).click();
    await expect(input).toHaveValue('');
    await input.fill('/missing | /setvar key=turns 2');
    await input.press('Enter');
    await expect(page.getByRole('alert')).toContainText('Unknown command');
    await expect(input).toHaveValue('/missing | /setvar key=turns 2');
    expect(mock.generations).toHaveLength(0);
});
