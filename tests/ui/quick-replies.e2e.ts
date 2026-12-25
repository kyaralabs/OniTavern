import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chatRow } from '../../shared/contracts/responses.ts';
import { SERAPHINA, connectToMock, readChats } from '../journeys/journey-utils.ts';
import { expect, test } from '../util/e2e-fixtures.ts';

test('a chat can have its own reply buttons, draft insertion and hidden triggers', async ({ page, server, mock }) => {
    connectToMock(server, mock);
    server.changeSettings((settings) =>
        Object.assign(settings.extension_settings, {
            quickReplyV2: { isEnabled: false, config: { setList: [] } },
        }),
    );
    const directory = join(server.userDir, 'chats', SERAPHINA.chatFolder);
    mkdirSync(directory, { recursive: true });
    writeFileSync(
        join(directory, 'Pier.jsonl'),
        '{"chat_metadata":{"integrity":"original"}}\n{"name":"Seraphina","mes":"Welcome!"}',
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/next#settings?file=Pier&avatar=' + SERAPHINA.chatFolder + '.png');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await page.getByRole('button', { name: /Quick Replies Reuse/ }).click();
    await page.getByLabel('Enable Quick Replies').check();
    await button('New set').click();
    await page.getByLabel('Set name').fill('Pier');
    await page.getByLabel('Insert into the message box').check();
    await page.getByLabel('When there’s a draft').selectOption('before');
    await button('Save set').click();
    await page.getByLabel('This chat', { exact: true }).selectOption('show');
    await button('New reply').click();
    await page.getByLabel('Button label').fill('Greeting');
    await page.getByLabel('Message or command').fill('Hello {{char}},');
    await page.getByText('Button and icon', { exact: true }).click();
    await page.getByLabel('Icon', { exact: true }).fill('fa-star');
    await button('Save reply').click();
    await button('New reply').click();
    await page.getByLabel('Button label').fill('Draft');
    await page.getByLabel('Message or command').fill('Welcome back');
    await page.getByText('Automatic triggers', { exact: true }).click();
    await page.getByLabel('When switching chats').check();
    await page.getByText('Button and icon', { exact: true }).click();
    await page.getByLabel('Hide from the bar').check();
    await button('Save reply').click();
    await button('Close Quick Replies').click();
    await button('Close').click();
    const bar = page.getByRole('group', { name: 'Quick Replies' });
    await expect(bar.getByRole('button')).toHaveCount(1);
    await expect(button('Greeting').locator('i.fa-star')).toBeVisible();
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    await composer.fill('how are you?');
    await button('Greeting').click();
    await expect(composer).toHaveValue('Hello Seraphina, how are you?');
    await composer.fill('');
    await page.reload();
    await expect(composer).toHaveValue(/Welcome back/);
    await expect(button('Greeting')).toBeVisible();
    const header = chatRow.parse(readChats(server, SERAPHINA.chatFolder)[0].header);
    expect(header.chat_metadata?.quickReply).toEqual({ setList: [{ set: 'Pier', isVisible: true }] });
    const saved = JSON.parse(readFileSync(join(server.userDir, 'QuickReplies', 'Pier.json'), 'utf8'));
    expect(saved.qrList).toMatchObject([{ icon: 'fa-star' }, { isHidden: true, executeOnChatChange: true }]);
});

test('a button can chain a linked reply with the parent label', async ({ page, server, mock }) => {
    connectToMock(server, mock);
    server.changeSettings((settings) =>
        Object.assign(settings.extension_settings, {
            quickReplyV2: { isEnabled: true, config: { setList: [{ set: 'Actions', isVisible: true }] } },
        }),
    );
    const set = {
        version: 2,
        name: 'Actions',
        qrList: [
            { id: 1, label: 'Wind', message: '/pass north', contextList: [{ set: 'Actions', isChained: true }] },
            {
                id: 2,
                label: 'Forecast',
                icon: 'fa-star',
                isHidden: true,
                message: '/setinput %%parent%% from {{pipe}}',
            },
        ],
    };
    writeFileSync(join(server.userDir, 'QuickReplies', 'Actions.json'), JSON.stringify(set));
    await page.goto('/next#chat?file=Temporary+chat&avatar=');
    await page.getByRole('button', { name: 'More for Wind' }).click();
    await page.getByRole('button', { name: 'Forecast' }).click();
    await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue('Wind from north');
});
