import { openChat, editMessage, chooseMessageAction } from './actions.ts';
import { readChats } from '../util/chat-steps.ts';
import { test, expect } from '../util/e2e-fixtures.ts';
import { restoreGoldenData } from './golden-utils.ts';

test('saved translations remain visible until the corresponding text is edited', async ({ page, server, mock }) => {
    restoreGoldenData(server.dataRoot, mock.url);
    await openChat(page, 'Mira - 2025-06-01@18h30m00s');
    const rows = page.getByRole('article');
    const reply = rows.nth(2);
    await expect(reply).toContainText('Oui. La tempête ne fera pas de différence.');
    await expect(reply).toContainText('Elle vérifie la mèche.');
    await editMessage(reply, 'Edited reply.');
    await page.reload();
    await expect(reply).toContainText('Edited reply.');
    await expect(reply).toContainText('Elle vérifie la mèche.');
    await expect(rows.nth(7)).toContainText('(shown text)');
});

test('reasoning edits keep the translated reply and the other swipe', async ({ page, server, mock }) => {
    restoreGoldenData(server.dataRoot, mock.url);
    const messages = () => readChats(server, 'Mira')[0].messages;
    const original = messages();
    await openChat(page, 'Mira - 2025-06-01@18h30m00s');
    const rows = page.getByRole('article');
    const reply = rows.nth(2);
    await expect(reply).toContainText('Elle vérifie la mèche.');
    await reply.getByRole('button', { name: 'Edit message' }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit message' });
    await expect(dialog.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue(original[2].mes);
    const thoughts = dialog.getByRole('textbox', { name: 'Reasoning' });
    await expect(thoughts).toHaveValue('She checks the wick first. The barometer is falling.');
    const reasoning = 'Check the fuel.';
    await thoughts.fill(reasoning);
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect
        .poll(() => messages()[2])
        .toMatchObject({
            mes: original[2].mes,
            swipes: original[2].swipes,
            extra: { reasoning },
            swipe_info: [{ extra: { reasoning: 'Short answer.' } }, { extra: { reasoning } }],
        });
    await page.reload();
    await expect(reply).toContainText('Oui. La tempête ne fera pas de différence.');
    await expect(reply).toContainText(reasoning);
    await chooseMessageAction(reply, 'Delete message');
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete message' }).click();
    await expect(rows).toHaveCount(original.length - 1);
    await expect.poll(messages).toEqual(original.toSpliced(2, 1));
});
