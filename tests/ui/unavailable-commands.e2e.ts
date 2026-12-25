import { connectToMock } from '../journeys/journey-utils.ts';
import { expect, test } from '../util/e2e-fixtures.ts';

test('deferred media commands give scripts a visible result through the pipe', async ({ page, server, mock }) => {
    connectToMock(server, mock);
    await page.goto('/next#chat?file=Temporary+chat&avatar=');
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    const message = 'not available in this version';
    for (const command of [
        '/img quiet=true 2ndpass=2 A blue ship',
        '/caption mesId=0 index=0 Describe this',
        '/tts voice="Tide keeper" Hello',
        '/emote type=sprite joy',
        '/lg char=Vela',
    ]) {
        await composer.fill(command + ' | /setinput');
        await page.getByRole('button', { name: 'Run command' }).click();
        await expect(composer).toHaveValue(message);
        await expect(page.getByText(message, { exact: true })).toBeVisible();
    }
    expect(mock.generations).toHaveLength(0);
});
