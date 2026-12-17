import { test, expect, openApp } from '../util/e2e-fixtures.js';

const TEST_MESSAGES = ['Run a tool', 'Tool result', 'Done'];

/**
 * Starts a temporary assistant chat with a user message, a tool call and an assistant reply.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<number>} ID of the last message
 */
async function startChatWithToolCall(page) {
    return await page.evaluate(async () => {
        const { addOneMessage, chat, newAssistantChat } = await import('/script.js');
        await newAssistantChat({ temporary: true });
        const messages = [
            { name: 'User', is_user: true, is_system: false, mes: 'Run a tool', extra: {} },
            {
                name: 'System',
                is_user: false,
                is_system: true,
                mes: 'Tool result',
                extra: { isSmallSys: true, tool_invocations: [{ id: 'call-1', name: 'lookup' }] },
            },
            { name: 'Assistant', is_user: false, is_system: false, mes: 'Done', extra: {} },
        ];
        for (const message of messages) {
            chat.push(message);
            await addOneMessage(message);
        }
        return chat.length - 1;
    });
}

/**
 * Lists the test messages left in the chat.
 * @param {import('@playwright/test').Page} page
 */
async function remainingMessages(page) {
    return await page.evaluate(async (testMessages) => {
        const { chat } = await import('/script.js');
        return chat
            .filter((message) => testMessages.includes(message.mes))
            .map((message) => ({
                mes: message.mes,
                toolCall: Array.isArray(message.extra?.tool_invocations),
            }));
    }, TEST_MESSAGES);
}

test.describe('deleting assistant messages with tool calls', () => {
    test.beforeEach(({ page }) => openApp(page));

    test('deletes preceding tool calls unless explicitly disabled', async ({ page }) => {
        let lastId = await startChatWithToolCall(page);
        await page.evaluate(async (lastId) => {
            const { deleteMessage } = await import('/script.js');
            await deleteMessage(lastId, undefined, false);
        }, lastId);
        const automatic = await remainingMessages(page);

        lastId = await startChatWithToolCall(page);
        await page.evaluate(async (lastId) => {
            const commands = window.SillyTavern.getContext().SlashCommandParser.commands;
            await commands.cut.callback(/** @type {any} */ ({ toolcalls: 'false' }), String(lastId));
        }, lastId);
        const disabled = await remainingMessages(page);

        await startChatWithToolCall(page);
        const range = await page.evaluate(async (testMessages) => {
            const { addOneMessage, chat } = await import('/script.js');
            const commands = window.SillyTavern.getContext().SlashCommandParser.commands;
            chat.push({ name: 'Assistant', is_user: false, is_system: false, mes: 'Later', extra: {} });
            await addOneMessage(chat.at(-1));
            await commands.del.callback(/** @type {any} */ ({ toolcalls: 'true' }), '2');
            return chat
                .filter((message) => new Set([...testMessages, 'Later']).has(message.mes))
                .map((message) => message.mes);
        }, TEST_MESSAGES);

        // Delete mode, from the chat's options menu: it opens after the menu's closing animation.
        lastId = await startChatWithToolCall(page);
        await page.evaluate(() => /** @type {HTMLElement} */ (document.querySelector('#option_delete_mes')).click());
        await expect(page.locator(`#chat .mes[mesid="${lastId}"] > .del_checkbox`)).toBeVisible();
        await page.evaluate(async (lastId) => {
            const { eventSource, eventTypes } = window.SillyTavern.getContext();
            const deleted = new Promise((resolve) => eventSource.once(eventTypes.MESSAGE_DELETED, resolve));
            /** @type {HTMLElement} */ (document.querySelector(`.mes[mesid="${lastId}"]`)).click();
            /** @type {HTMLElement} */ (document.querySelector('#dialogue_del_mes_ok')).click();
            await deleted;
        }, lastId);
        const deleteMode = await remainingMessages(page);

        expect(automatic).toEqual([{ mes: 'Run a tool', toolCall: false }]);
        expect(disabled).toEqual([
            { mes: 'Run a tool', toolCall: false },
            { mes: 'Tool result', toolCall: true },
        ]);
        expect(range).toEqual(['Run a tool']);
        expect(deleteMode).toEqual([{ mes: 'Run a tool', toolCall: false }]);
    });
});
