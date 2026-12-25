import { chatRow } from '../../shared/contracts/responses.ts';
import { readChats } from '../journeys/journey-utils.ts';
import { test, expect } from '../util/e2e-fixtures.ts';
import { omitPreviewVariable, restoreGoldenData } from './golden-utils.ts';
import { executeScript, openScriptChat, scriptHosts } from './vite-prompts.ts';

const script = [
    '/prompt default=North placeholder="Your heading" okButton=Sail onSuccess={: /setvar key=chosen yes :} Where to? | /setvar key=heading',
    '/buttons labels=["Salt",{"text":"Pepper","tooltip":"Hot","icon":"fa-pepper-hot"}] multiple=true Choose spices | /setvar key=spices',
    '/popup okButton=Keep cancelButton=Discard result=true Keep the cargo? | /setvar key=keep',
    '/input placeholder="A new name" onCancel={: /setvar key=cancelled yes :} Rename your ship?',
    '/loader-wrap toast=none {: /echo severity=success "Prepared" :} | /setvar key=ready',
    '/loader-show blocking=false onHide={: /setvar key=hidden yes :} | /loader-hide handle={{pipe}} | /setvar key=removed',
    '/loader-show onStop={: /setvar key=stopped yes :} | /loader-stop handle={{pipe}} | /setvar key=finished',
].join(' || ');

for (const [mode, open] of Object.entries(scriptHosts)) {
    test(`dialog choices, callbacks and loader results (${mode})`, async ({ page, server, mock }) => {
        restoreGoldenData(server.dataRoot, mock.url, omitPreviewVariable);
        // Keep the legacy startup notices above the dialog buttons.
        await page.setViewportSize({ width: 1280, height: 1200 });
        await openScriptChat(page, open);
        const running = executeScript(page, !open, script);
        const field = page.getByPlaceholder('Your heading');
        await expect(field).toHaveValue('North');
        await field.fill('West');
        await page.getByText('Sail', { exact: true }).click();
        await page.getByTitle('Hot', { exact: true }).click();
        await page.getByRole('button', { name: /Salt/ }).click();
        await page.getByText('Ok', { exact: true }).click();
        await page.getByText('Discard', { exact: true }).click();
        await page.getByPlaceholder('A new name').press('Escape');
        await running;
        const saved = () => chatRow.parse(readChats(server, 'Vela')[0].header).chat_metadata?.variables;
        await expect.poll(saved).toHaveProperty('finished');
        expect(JSON.stringify(saved(), null, 4) + '\n').toMatchSnapshot('command-dialogs.json');
    });
}

test('a loader keeps its scope and runs Stop in the chat opened by /go', async ({ page, server, mock }) => {
    restoreGoldenData(server.dataRoot, mock.url, omitPreviewVariable);
    await openScriptChat(page, null);
    await executeScript(
        page,
        true,
        '/let course North || /loader-show blocking=false onStop={: /send Sailing {{var::course}} :} || /go Harbour Watch',
    );
    await expect(page.getByText('Papers, please.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Pause script' })).toHaveCount(0);
    const saved = page.waitForResponse('**/api/chats/group/save');
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    expect((await saved).ok()).toBe(true);
    await page.reload();
    await expect(page.getByText('Sailing North')).toBeVisible();
});
