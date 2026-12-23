/**
 * Starting a new chat from the options menu: the chat on screen starts over from the greeting, in a new file, and
 * the old chat is kept unless the user asks to delete it.
 */
import { test, expect } from '../util/e2e-fixtures.ts';
import {
    SERAPHINA,
    chooseOption,
    connectToMock,
    lastMessage,
    messages,
    openCharacter,
    openConnectedApp,
    readChats,
    replyInTurn,
    sendMessage,
    summarize,
    waitForIdle,
    withShortGreeting,
} from './journey-utils.ts';

const greeting = { user: false, mes: SERAPHINA.greetingStart };

/**
 * Seraphina's saved chats, by file name, each reduced to who said what.
 * @param {import('../util/e2e-fixtures.ts').WorkerServer} server
 */
const savedChats = (server) =>
    readChats(server, SERAPHINA.chatFolder).map((chat) => ({
        file: chat.file,
        messages: withShortGreeting(chat.messages.map(summarize)),
    }));

test.beforeEach(async ({ page, server, mock }) => {
    connectToMock(server, mock);
    await openConnectedApp(page);
    await openCharacter(page, SERAPHINA.name);
    replyInTurn(mock, ['Rest now.']);
    await sendMessage(page, 'Thank you.');
    await expect(lastMessage(page).locator('.mes_text')).toHaveText('Rest now.');
    await waitForIdle(page);
    await expect.poll(() => savedChats(server).map((chat) => chat.messages?.length)).toEqual([3]);
});

for (const deleteCurrent of [false, true]) {
    test(`starting a new chat shows the greeting only, and ${deleteCurrent ? 'deletes' : 'keeps'} the old chat when asked`, async ({
        page,
        server,
        mock,
    }) => {
        const [oldChat] = savedChats(server);

        await chooseOption(page, 'Start new chat');
        const popup = page.locator('dialog.popup[open]');
        await expect(popup).toContainText('Start new chat?');
        await popup.locator('#del_chat_checkbox').setChecked(deleteCurrent);
        await popup.locator('.popup-button-ok').click();

        await expect(messages(page)).toHaveCount(1);
        await expect(lastMessage(page)).toHaveAttribute('ch_name', SERAPHINA.name);
        await expect(lastMessage(page).locator('.mes_text')).toContainText('You wake with a start');

        // A new file holds the new chat; the old one is kept as it was, or deleted.
        const files = () => {
            const chats = savedChats(server);
            return {
                count: chats.length,
                newChat: chats.find((chat) => chat.file !== oldChat.file)?.messages,
                oldChat: chats.find((chat) => chat.file === oldChat.file),
            };
        };
        await expect.poll(files).toEqual({
            count: deleteCurrent ? 1 : 2,
            newChat: [greeting],
            oldChat: deleteCurrent ? undefined : oldChat,
        });

        // The new chat goes on by itself.
        replyInTurn(mock, ['Good morning.']);
        await sendMessage(page, 'Hello again.');
        await expect(lastMessage(page).locator('.mes_text')).toHaveText('Good morning.');
        await waitForIdle(page);
        await expect(messages(page)).toHaveCount(3);
        // Its prompt has none of the old chat.
        const prompt = JSON.stringify(mock.generations.at(-1)?.body.messages);
        expect(prompt).toContain('Hello again.');
        expect(prompt).not.toContain('Thank you.');
        await expect
            .poll(() => savedChats(server).find((chat) => chat.file !== oldChat.file)?.messages)
            .toEqual([greeting, { user: true, mes: 'Hello again.' }, { user: false, mes: 'Good morning.' }]);
        expect(files().oldChat).toEqual(deleteCurrent ? undefined : oldChat);
    });
}

test('saves on either side of a rename leave only the latest edit under the new name', async ({ page, server }) => {
    await page.evaluate(async () => {
        const { chat, getCurrentChatId, renameChat, saveChat } = await import('/script.js');
        chat[1].mes = 'Edited before the rename';
        // Make the save large enough to compress, then request the rename before it finishes.
        chat[1].extra = { ...chat[1].extra, note: 'x'.repeat(300_000) };
        const first = saveChat();
        const rename = renameChat(getCurrentChatId(), 'Later');
        chat[1].mes = 'Edited during the rename';
        await Promise.all([first, rename, saveChat()]);
    });
    const chats = readChats(server, SERAPHINA.chatFolder);
    expect(chats.map((chat) => chat.file)).toEqual(['Later.jsonl']);
    expect(chats[0].messages[1].mes).toBe('Edited during the rename');
});

test('a late chat load cannot replace a newer chat or redirect its edits', async ({ page, server }) => {
    const [original] = savedChats(server);
    const late = Promise.withResolvers();
    await page.route('**/api/chats/get', async (route) => {
        if (route.request().postDataJSON().file_name === 'Other') return route.continue();
        await late.promise;
        await route.continue();
    });

    const loading = page.waitForRequest('**/api/chats/get');
    const first = page.evaluate(async () => {
        const { getCurrentChatId, openCharacterChat } = await import('/script.js');
        await openCharacterChat(getCurrentChatId());
    });
    const pending = await loading;
    const loadingId = pending.postDataJSON().file_name;
    await page.evaluate(async (id) => {
        const { localforage } = await import('/lib.js');
        await localforage.createInstance({ name: 'SillyTavern_Prompts' }).setItem(id, [{ mesId: 1 }]);
    }, loadingId);
    const saved = await page.evaluate(async () => {
        const { openCharacterChat, saveChatConditional } = await import('/script.js');
        const incompleteSave = await saveChatConditional();
        await openCharacterChat('Other');
        return incompleteSave;
    });
    late.resolve(undefined);
    await first;

    expect(saved).toBe(false);
    const stored = await page.evaluate(async (id) => {
        const { localforage } = await import('/lib.js');
        return localforage.createInstance({ name: 'SillyTavern_Prompts' }).getItem(id);
    }, loadingId);
    expect(stored).toEqual([{ mesId: 1 }]);
    await expect(messages(page)).toHaveCount(1);
    await sendMessage(page, 'New conversation.');
    await expect
        .poll(() => savedChats(server).find((chat) => chat.file === 'Other.jsonl')?.messages[1]?.mes)
        .toBe('New conversation.');
    expect(savedChats(server).find((chat) => chat.file === original.file)).toEqual(original);
});
