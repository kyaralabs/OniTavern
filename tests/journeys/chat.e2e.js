/**
 * Chat journeys: send a message and get a reply, swipe, edit, delete, regenerate and continue. Each test uses the
 * app like a user does, checks what the user sees, and checks the chat file the server saved.
 */
import { test, expect } from '../util/e2e-fixtures.js';
import {
    SERAPHINA,
    chooseOption,
    connectToMock,
    lastMessage,
    messages,
    openCharacter,
    openConnectedApp,
    replyInTurn,
    savedMessages,
    sendMessage,
    waitForIdle,
    withShortGreeting,
} from './journey-utils.js';

const greeting = { user: false, mes: SERAPHINA.greetingStart };

test.beforeEach(async ({ page, server, mock }) => {
    connectToMock(server, mock);
    await openConnectedApp(page);
    await openCharacter(page, SERAPHINA.name);
});

/**
 * The saved messages of Seraphina's only chat.
 * @param {import('../util/e2e-fixtures.js').WorkerServer} server
 */
const saved = (server) => withShortGreeting(savedMessages(server, SERAPHINA.chatFolder));

test('sending a message shows it and the reply, and saves both', async ({ page, server, mock }) => {
    replyInTurn(mock, ['The tea is chamomile.']);

    await sendMessage(page, 'What is in this tea?');

    await expect(messages(page)).toHaveCount(3);
    await expect(messages(page).nth(1)).toHaveAttribute('is_user', 'true');
    await expect(messages(page).nth(1).locator('.mes_text')).toHaveText('What is in this tea?');
    await expect(lastMessage(page)).toHaveAttribute('ch_name', SERAPHINA.name);
    await expect(lastMessage(page).locator('.mes_text')).toHaveText('The tea is chamomile.');
    await waitForIdle(page);
    await expect(page.locator('#send_textarea')).toHaveValue('');

    // The provider got the user's message last.
    expect(mock.generations).toHaveLength(1);
    expect(mock.generations[0].body.messages.at(-1)).toMatchObject({ role: 'user', content: 'What is in this tea?' });

    await expect
        .poll(() => saved(server))
        .toEqual([
            greeting,
            { user: true, mes: 'What is in this tea?' },
            { user: false, mes: 'The tea is chamomile.' },
        ]);
});

test('swiping generates another reply, and swiping back and forth shows each one', async ({ page, server, mock }) => {
    replyInTurn(mock, ['First answer.', 'Second answer.']);
    await sendMessage(page, 'Where am I?');
    await expect(lastMessage(page).locator('.mes_text')).toHaveText('First answer.');
    await waitForIdle(page);

    const counter = lastMessage(page).locator('.swipes-counter');

    // Swiping right on the last reply asks for a new one.
    await lastMessage(page).locator('.swipe_right').click();
    await expect(lastMessage(page).locator('.mes_text')).toHaveText('Second answer.');
    await waitForIdle(page);
    await expect(counter).toHaveText('2/2');
    expect(mock.generations).toHaveLength(2);
    await expect
        .poll(() => saved(server)?.[2])
        .toEqual({
            user: false,
            mes: 'Second answer.',
            swipes: ['First answer.', 'Second answer.'],
            swipe_id: 1,
        });

    // Back to the first one: no new request.
    await lastMessage(page).locator('.swipe_left').click();
    await expect(lastMessage(page).locator('.mes_text')).toHaveText('First answer.');
    await expect(counter).toHaveText('1/2');
    await expect
        .poll(() => saved(server)?.[2])
        .toEqual({
            user: false,
            mes: 'First answer.',
            swipes: ['First answer.', 'Second answer.'],
            swipe_id: 0,
        });

    // And forward again to the second one, which exists already: still no new request.
    await lastMessage(page).locator('.swipe_right').click();
    await expect(lastMessage(page).locator('.mes_text')).toHaveText('Second answer.');
    await expect(counter).toHaveText('2/2');
    await expect.poll(() => saved(server)?.[2]?.swipe_id).toBe(1);
    expect(mock.generations).toHaveLength(2);

    // The user's message is still the one before the swipes.
    await expect(messages(page)).toHaveCount(3);
    expect(saved(server)?.[1]).toEqual({ user: true, mes: 'Where am I?' });
});

test('editing a message changes what is shown and saved', async ({ page, server, mock }) => {
    replyInTurn(mock, ['You are in my cottage.']);
    await sendMessage(page, 'Where am I?');
    await expect(lastMessage(page).locator('.mes_text')).toHaveText('You are in my cottage.');
    await waitForIdle(page);

    // Edit the reply.
    await lastMessage(page).locator('.mes_edit').click();
    await lastMessage(page).locator('#curEditTextarea').fill('You are in my cottage, in the forest.');
    await lastMessage(page).locator('.mes_edit_done').click();
    await expect(lastMessage(page).locator('.mes_text')).toHaveText('You are in my cottage, in the forest.');

    // Edit the user's message.
    const userMessage = messages(page).nth(1);
    await userMessage.locator('.mes_edit').click();
    await userMessage.locator('#curEditTextarea').fill('Where am I, exactly?');
    await userMessage.locator('.mes_edit_done').click();
    await expect(userMessage.locator('.mes_text')).toHaveText('Where am I, exactly?');
    await expect(page.locator('#curEditTextarea')).toHaveCount(0);

    await expect
        .poll(() => saved(server))
        .toEqual([
            greeting,
            { user: true, mes: 'Where am I, exactly?' },
            { user: false, mes: 'You are in my cottage, in the forest.' },
        ]);
    // Editing does not generate.
    expect(mock.generations).toHaveLength(1);
});

test('deleting a message from its edit buttons removes it', async ({ page, server, mock }) => {
    replyInTurn(mock, ['Rest now.']);
    await sendMessage(page, 'Thank you.');
    await expect(lastMessage(page).locator('.mes_text')).toHaveText('Rest now.');
    await waitForIdle(page);

    await lastMessage(page).locator('.mes_edit').click();
    await lastMessage(page).locator('.mes_edit_delete').click();
    // The app asks first.
    const popup = page.locator('dialog.popup[open]');
    await expect(popup).toContainText('Are you sure you want to delete this message?');
    await popup.locator('.popup-button-ok').click();

    await expect(messages(page)).toHaveCount(2);
    await expect(lastMessage(page).locator('.mes_text')).toHaveText('Thank you.');
    await expect.poll(() => saved(server)).toEqual([greeting, { user: true, mes: 'Thank you.' }]);
});

test('deleting messages from the options menu removes the selected one and those after it', async ({
    page,
    server,
    mock,
}) => {
    replyInTurn(mock, ['Rest now.']);
    await sendMessage(page, 'Thank you.');
    await expect(lastMessage(page).locator('.mes_text')).toHaveText('Rest now.');
    await waitForIdle(page);
    await expect.poll(() => saved(server)).toHaveLength(3);

    await chooseOption(page, 'Delete messages');
    // Each message gets a checkbox, and the input box makes way for the Delete and Cancel buttons.
    await expect(messages(page).locator('.del_checkbox')).toHaveCount(3);
    for (const checkbox of await messages(page).locator('.del_checkbox').all()) {
        await expect(checkbox).toBeVisible();
    }
    await expect(page.locator('#send_form')).toBeHidden();
    // Clicking the user's message selects it and every message after it.
    await messages(page).nth(1).click();
    await expect(messages(page).nth(1)).toHaveClass(/selected/);
    await expect(messages(page).nth(2)).toHaveClass(/selected/);
    await expect(messages(page).nth(0)).not.toHaveClass(/selected/);
    await page.locator('#dialogue_del_mes_ok').click();

    await expect(messages(page)).toHaveCount(1);
    await expect(page.locator('#send_form')).toBeVisible();
    await expect.poll(() => saved(server)).toEqual([greeting]);
});

test('regenerating replaces the last reply with a new one', async ({ page, server, mock }) => {
    replyInTurn(mock, ['Rest now.', 'Drink your tea.']);
    await sendMessage(page, 'Thank you.');
    await expect(lastMessage(page).locator('.mes_text')).toHaveText('Rest now.');
    await waitForIdle(page);

    await chooseOption(page, 'Regenerate');
    await expect(lastMessage(page).locator('.mes_text')).toHaveText('Drink your tea.');
    await waitForIdle(page);
    await expect(messages(page)).toHaveCount(3);

    // The new request ends with the user's message, not with the reply it replaces.
    expect(mock.generations).toHaveLength(2);
    expect(mock.generations[1].body.messages.at(-1)).toMatchObject({ role: 'user', content: 'Thank you.' });
    await expect
        .poll(() => saved(server))
        .toEqual([greeting, { user: true, mes: 'Thank you.' }, { user: false, mes: 'Drink your tea.' }]);
});

test('continuing adds to the end of the last reply', async ({ page, server, mock }) => {
    replyInTurn(mock, ['Rest now.', 'Drink your tea.']);
    await sendMessage(page, 'Thank you.');
    await expect(lastMessage(page).locator('.mes_text')).toHaveText('Rest now.');
    await waitForIdle(page);

    await chooseOption(page, 'Continue');
    // The continuation goes after a space: the default "Continue Postfix".
    await expect(lastMessage(page).locator('.mes_text')).toHaveText('Rest now. Drink your tea.');
    await waitForIdle(page);
    await expect(messages(page)).toHaveCount(3);

    // The provider is shown the reply to continue, then asked to continue it.
    expect(mock.generations).toHaveLength(2);
    expect(mock.generations[1].body.messages.slice(-2)).toEqual([
        { role: 'assistant', content: 'Rest now.' },
        { role: 'system', content: '[Continue your last message without repeating its original content.]' },
    ]);
    await expect
        .poll(() => saved(server))
        .toEqual([greeting, { user: true, mes: 'Thank you.' }, { user: false, mes: 'Rest now. Drink your tea.' }]);
});

test('tool results stay with the swipe that requested them', async ({ page, server, mock }) => {
    await page.evaluate(async () => {
        const { ToolManager } = await import('/scripts/tool-calling.js');
        const { oai_settings } = await import('/scripts/openai.js');
        oai_settings.function_calling = true;
        ToolManager.registerFunctionTool({
            name: 'weather',
            displayName: 'weather',
            description: 'Get the weather',
            parameters: { type: 'object', properties: {} },
            action: () => 'Sunny',
        });
    });

    const tool = { index: 0, id: 'weather_call', type: 'function', function: { name: 'weather', arguments: '{}' } };
    const replies = [{ content: 'Cloudy.' }, { content: '', tool_calls: [tool] }, { content: 'Sunny.' }];
    mock.chatHandler = (_, res) => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ choices: [{ index: 0, message: replies.shift() }] }));
    };
    await sendMessage(page, 'How is the weather?');
    const last = lastMessage(page);
    await expect(last.locator('.mes_text')).toHaveText('Cloudy.');
    await waitForIdle(page);
    await last.locator('.swipe_right').click();
    await expect(last.locator('.mes_text')).toHaveText('Sunny.');
    await expect(last.locator('.mes_swipe_tool_calls summary')).toContainText('weather');
    expect(mock.generations.at(-1).body.messages).toContainEqual(
        expect.objectContaining({ role: 'tool', tool_call_id: tool.id }),
    );
    await expect.poll(() => saved(server)?.at(-1)?.swipes).toEqual(['Cloudy.', 'Sunny.']);
    await last.locator('.swipe_left').click();
    await expect(last.locator('.mes_text')).toHaveText('Cloudy.');
    await expect(last.locator('.mes_swipe_tool_calls summary')).toHaveCount(0);
});

test('Stop during a tool releases sending and skips subsequent calls', async ({ page, mock }) => {
    await page.evaluate(async () => {
        const { ToolManager } = await import('/scripts/tool-calling.js');
        const { oai_settings } = await import('/scripts/openai.js');
        oai_settings.function_calling = true;
        ToolManager.registerFunctionTool({
            name: 'lookup',
            displayName: 'Lookup',
            description: 'Look up a book',
            parameters: { type: 'object', properties: {} },
            action: () => {
                document.body.dataset.called = (document.body.dataset.called ?? '') + 'x';
                return new Promise(() => {});
            },
        });
    });
    const tool_calls = ['a', 'b'].map((id) => ({
        id,
        type: 'function',
        function: { name: 'lookup', arguments: '{}' },
    }));
    mock.chatHandler = (_, res) => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: null, tool_calls } }] }));
    };
    await sendMessage(page, 'Look up a book.');
    await expect(page.locator('body')).toHaveAttribute('data-called', 'x');
    await page.locator('#mes_stop').click();
    await waitForIdle(page);
    await expect(page.locator('body')).toHaveAttribute('data-called', 'x');
    expect(mock.generations).toHaveLength(1);
});
