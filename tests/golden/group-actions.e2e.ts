import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '../util/e2e-fixtures.ts';
import { MockServer } from '../util/mock-server.ts';
import { restoreGoldenData } from './golden-utils.ts';
import { chooseReplyAction, openPreviewChat, sendPreviewMessage } from './preview-actions.ts';

test('a phone creates a manual group, chooses a speaker and reopens its renamed chat (/next)', async ({
    page,
    server,
    mock,
}) => {
    restoreGoldenData(server.dataRoot, mock.url, (settings) => {
        settings.power_user.disable_group_trimming = false;
        settings.oai_settings.send_if_empty = '';
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/next');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button('Choose a character').click();
    await button('Groups').click();
    await button('New group').click();
    await page.getByLabel('Group name').fill('Pier watch');
    await button('Add members').click();
    await button('Add Bram').click();
    await button('Add Cora').click();
    await button('Done').click();
    await button('Move Cora up').click();
    await page.getByLabel('Reply order').selectOption({ label: 'Manual' });
    await button('Create group').click();
    const rows = page.getByRole('article');
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText('Cora');
    await sendPreviewMessage(page, 'Any news?');
    await expect(rows.last()).toContainText('Any news?');
    await expect(button('Stop')).toBeHidden();
    expect(mock.generations).toHaveLength(0);
    mock.chatHandler = (_, res) =>
        MockServer.sendJson(res, 200, MockServer.completion('Ferry due.\nCora: Late again?'));
    await button('Add files or run reply actions').click();
    await page.getByRole('menuitem', { name: 'Ask Bram' }).click();
    await expect(rows.last()).toContainText('Ferry due.');
    await expect(rows.last()).not.toContainText('Late again?');
    await expect(page.getByText('Saving…', { exact: true })).toBeHidden();
    const draft = page.getByRole('textbox', { name: 'Message', exact: true });
    await draft.fill('Next crossing?');
    await button('Chat options').click();
    await button('Edit group').click();
    await button('Mute Cora').click();
    await button('Save group').click();
    await expect(draft).toHaveValue('Next crossing?');
    await draft.clear();
    await button('Chat options').click();
    await button('Rename chat').click();
    await page.getByLabel('Chat title').fill('Tuesday');
    await button('Rename').click();
    await expect(page).toHaveURL(/file=Tuesday&group=/);
    await page.reload();
    await expect(rows).toHaveCount(4);
    await expect(rows.last()).toContainText('Bram');
    await expect(rows.last()).toContainText('Ferry due.');
    expect(mock.generations).toHaveLength(1);
});

test('each group reply is saved before the next, and regeneration replaces only that round (/next)', async ({
    page,
    server,
    mock,
}) => {
    restoreGoldenData(server.dataRoot, mock.url, (settings) => {
        settings.oai_settings.send_if_empty = '';
    });
    const file = '1735689600001';
    const saved = () => fs.readFileSync(path.join(server.userDir, 'group chats', file + '.jsonl'), 'utf8');
    await openPreviewChat(page, file);
    const savedBefore: string[] = [];
    mock.chatHandler = (_, res) => {
        const count = mock.generations.length;
        savedBefore.push(saved());
        MockServer.sendJson(res, 200, MockServer.completion('Reply ' + count + '.'));
    };
    await sendPreviewMessage(page, 'Today?');
    const rows = page.getByRole('article');
    await expect(rows.last()).toContainText('Reply 2');
    expect(savedBefore[1]).toContain('Reply 1');
    const count = await rows.count();
    await chooseReplyAction(page, 'Regenerate');
    await expect(rows.last()).toContainText('Reply 4');
    await expect(page.getByText('Saving…', { exact: true })).toBeHidden();
    await page.reload();
    await expect(rows).toHaveCount(count);
    await expect(rows.nth(count - 3)).toContainText('Today?');
    await expect(rows.nth(count - 2)).toContainText('Reply 3');
    await expect(rows.last()).toContainText('Reply 4');
    expect(saved()).not.toContain('Reply 1');
});
