import { test, expect } from '../util/e2e-fixtures.js';
import { openCharacter, openGoldenApp, restoreGoldenData } from './golden-utils.js';

test('saved translations remain visible until the corresponding text is edited', async ({ page, server, mock }) => {
    restoreGoldenData(server.dataRoot, mock.url);
    await openGoldenApp(page);
    const openChat = () => openCharacter(page, 'Mira.png', 'Mira - 2025-06-01@18h30m00s');
    await openChat();

    const reply = page.locator('#chat .mes[mesid="2"]');
    const draft = page.locator('#chat .mes[mesid="7"] .mes_text');
    await expect(draft).toContainText('(shown text)');
    await expect(reply.locator('.mes_text')).toHaveText('Oui. La tempête ne fera pas de différence.');
    await expect(reply.locator('.mes_reasoning')).toHaveText('Elle vérifie la mèche.');

    await reply.locator('.mes_edit').dispatchEvent('click');
    await reply.locator('#curEditTextarea').fill('Edited reply.');
    const saved = page.waitForResponse('**/api/chats/save');
    await reply.locator('.mes_edit_done').dispatchEvent('click');
    await saved;
    await openChat();
    await expect(reply.locator('.mes_text')).toHaveText('Edited reply.');
    await expect(reply.locator('.mes_reasoning')).toHaveText('Elle vérifie la mèche.');
    await expect(draft).toContainText('(shown text)');
});
