import { test, expect } from '../util/e2e-fixtures.js';
import { restoreGoldenData } from './golden-utils.js';
import { message, openChat, openGoldenApp } from './legacy-actions.js';

test('saved translations remain visible until the corresponding text is edited', async ({ page, server, mock }) => {
    restoreGoldenData(server.dataRoot, mock.url);
    await openGoldenApp(page);
    const mira = { avatar: 'Mira.png', chat: 'Mira - 2025-06-01@18h30m00s' };
    await openChat(page, mira);

    const reply = message(page, 2);
    const draft = message(page, 7).text;
    await expect(draft).toContainText('(shown text)');
    await expect(reply.text).toHaveText('Oui. La tempête ne fera pas de différence.');
    await expect(reply.reasoning).toHaveText('Elle vérifie la mèche.');

    await reply.edit('Edited reply.');
    await openChat(page, mira);
    await expect(reply.text).toHaveText('Edited reply.');
    await expect(reply.reasoning).toHaveText('Elle vérifie la mèche.');
    await expect(draft).toContainText('(shown text)');
});
