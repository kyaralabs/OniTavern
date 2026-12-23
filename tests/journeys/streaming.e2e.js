/**
 * Streamed replies: shown piece by piece as the provider sends them, and stopped by the user midway. The mock
 * provider sends each piece only when the test says so, so nothing depends on timing.
 */
import { test, expect, ignoreSettingsSaves } from '../util/e2e-fixtures.ts';
import {
    SERAPHINA,
    connectToMock,
    chooseOption,
    replyInTurn,
    holdStream,
    lastMessage,
    messages,
    openCharacter,
    openConnectedApp,
    savedMessages,
    sendPiece,
    sendMessage,
    waitForIdle,
    withShortGreeting,
} from './journey-utils.ts';

const greeting = { user: false, mes: SERAPHINA.greetingStart };

test.beforeEach(async ({ page, server, mock }) => {
    await ignoreSettingsSaves(page);
    connectToMock(server, mock, { stream: true });
    await openConnectedApp(page);
    await openCharacter(page, SERAPHINA.name);
});

/**
 * The saved messages of Seraphina's only chat.
 * @param {import('../util/e2e-fixtures.ts').WorkerServer} server
 */
const saved = (server) => withShortGreeting(savedMessages(server, SERAPHINA.chatFolder));

test('a streamed reply shows each piece as it arrives, then the whole reply', async ({ page, server, mock }) => {
    const { opened } = holdStream(mock);
    await sendMessage(page, 'Is it safe here?');

    const stream = await opened;
    expect(stream.body.stream).toBe(true);
    // While the reply streams, the user can stop it, and cannot send.
    await expect(page.locator('#mes_stop')).toBeVisible();
    await expect(page.locator('#send_but')).toBeHidden();

    const reply = lastMessage(page).locator('.mes_text');
    await sendPiece(page, stream, 'You are safe.', reply, 'You are safe.');
    await expect(lastMessage(page)).toHaveAttribute('ch_name', SERAPHINA.name);

    await sendPiece(page, stream, ' The wards hold', reply, 'You are safe. The wards hold');
    await expect(page.locator('#mes_stop')).toBeVisible();

    await sendPiece(page, stream, ' the beasts away.', reply, 'You are safe. The wards hold the beasts away.');

    stream.end();
    await waitForIdle(page);
    await expect(reply).toHaveText('You are safe. The wards hold the beasts away.');
    await expect(messages(page)).toHaveCount(3);
    expect(mock.generations).toHaveLength(1);

    await expect
        .poll(() => saved(server))
        .toEqual([
            greeting,
            { user: true, mes: 'Is it safe here?' },
            { user: false, mes: 'You are safe. The wards hold the beasts away.' },
        ]);
});

test('stopping a streamed reply keeps the part received, and ends the request', async ({ page, server, mock }) => {
    const { opened, closedEarly } = holdStream(mock);
    await sendMessage(page, 'Tell me about the forest.');

    const stream = await opened;
    const reply = lastMessage(page).locator('.mes_text');
    await sendPiece(page, stream, 'The forest is old,', reply, 'The forest is old,');
    await sendPiece(page, stream, ' older than', reply, 'The forest is old, older than');

    await page.locator('#mes_stop').click();

    await waitForIdle(page);
    // The provider's connection is closed before its reply ended.
    expect(await closedEarly).toBe(true);
    // The part received stays, as the last message.
    await expect(reply).toHaveText('The forest is old, older than');
    await expect(messages(page)).toHaveCount(3);

    await expect
        .poll(() => saved(server))
        .toEqual([
            greeting,
            { user: true, mes: 'Tell me about the forest.' },
            { user: false, mes: 'The forest is old, older than' },
        ]);

    // The chat goes on as usual afterwards.
    const next = holdStream(mock);
    await sendMessage(page, 'Go on.');
    const nextStream = await next.opened;
    nextStream.send('Older than memory.');
    nextStream.end();
    await expect(lastMessage(page).locator('.mes_text')).toHaveText('Older than memory.');
    await waitForIdle(page);
    await expect(messages(page)).toHaveCount(5);
    expect(mock.generations).toHaveLength(2);
    await expect
        .poll(() => saved(server)?.slice(3))
        .toEqual([
            { user: true, mes: 'Go on.' },
            { user: false, mes: 'Older than memory.' },
        ]);
});

test('Stop keeps partial text without executing a tool received before the stream ended', async ({
    page,
    mock,
    server,
}) => {
    await page.evaluate(async () => {
        const { ToolManager } = await import('/scripts/tool-calling.js');
        const { oai_settings } = await import('/scripts/openai.js');
        oai_settings.function_calling = true;
        const { eventSource, event_types } = await import('/script.js');
        eventSource.once(event_types.STREAM_TOKEN_RECEIVED, (text) => (document.body.dataset.token = text));
        ToolManager.registerFunctionTool({
            name: 'lookup',
            displayName: 'Lookup',
            description: 'Look up a book',
            parameters: { type: 'object', properties: {} },
            action: () => (document.body.dataset.called = 'yes'),
        });
    });
    mock.chatHandler = (_, res) => {
        const delta = {
            content: 'Partial.',
            tool_calls: [{ index: 0, id: 'id', type: 'function', function: { name: 'lookup', arguments: '{}' } }],
        };
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta }] }) + '\n\n');
    };
    await sendMessage(page, 'Look up a book.');
    await expect(page.locator('body')).toHaveAttribute('data-token', 'Partial.');
    await page.locator('#mes_stop').click();
    await expect(page.locator('body')).not.toHaveAttribute('data-called');
    await waitForIdle(page);
    await expect.poll(() => saved(server)?.at(-1)?.mes).toBe('Partial.');
    await expect(page.locator('body')).not.toHaveAttribute('data-called');
    expect(mock.generations).toHaveLength(1);
});

for (const stream of [false, true]) {
    test(`Continue leaves the edited prefix intact (stream = ${stream})`, async ({ page, mock, server }) => {
        replyInTurn(mock, ['Rest now.', 'Drink your tea.']);
        await sendMessage(page, 'Thanks.');
        await expect(lastMessage(page).locator('.mes_text')).toHaveText('Rest now.');
        await waitForIdle(page);
        const edited = await page.evaluate(async (stream) => {
            const { oai_settings } = await import('/scripts/openai.js');
            oai_settings.stream_openai = stream;
            const { power_user } = await import('/scripts/power-user.js');
            power_user.auto_swipe = true;
            power_user.auto_swipe_minimum_length = 20;
            const context = window.SillyTavern.getContext();
            const message = context.chat.at(-1);
            message.mes = `Rest now.\n${context.name1}: Already?`;
            context.updateMessageBlock(context.chat.length - 1, message);
            await context.saveChat();
            return message.mes;
        }, stream);
        await chooseOption(page, 'Continue');
        await expect.poll(() => saved(server)?.at(-1)?.mes).toBe(edited + ' Drink your tea.');
        expect(mock.generations.at(-1).body.stream).toBe(stream);
    });
}

test('continuing a translated reply keeps the translation of unchanged reasoning', async ({ page, mock }) => {
    replyInTurn(mock, ['Rest now.', 'Drink your tea.']);
    await sendMessage(page, 'Thanks.');
    const reply = lastMessage(page);
    await expect(reply.locator('.mes_text')).toHaveText('Rest now.');
    await waitForIdle(page);

    await page.evaluate(async () => {
        const context = window.SillyTavern.getContext();
        const message = context.chat.at(-1);
        const { regex_placement } = await import('/scripts/extensions/regex/engine.js');
        context.extensionSettings.regex = [
            {
                id: crypto.randomUUID(),
                scriptName: 'Expand reasoning once',
                disabled: false,
                markdownOnly: false,
                runOnEdit: false,
                substituteRegex: 0,
                minDepth: null,
                maxDepth: null,
                findRegex: '/comfort/g',
                replaceString: 'offer comfort',
                placement: [regex_placement.REASONING],
                promptOnly: false,
                trimStrings: [],
            },
        ];
        Object.assign(message.extra, {
            display_text: 'Reposez-vous.',
            reasoning: 'Offer comfort.',
            reasoning_duration: 1234,
            reasoning_display_text: 'La rassurer.',
        });
        context.updateMessageBlock(context.chat.length - 1, message);
        await context.saveChat();
    });
    await expect(reply.locator('.mes_text')).toHaveText('Reposez-vous.');
    await chooseOption(page, 'Continue');
    await expect(reply.locator('.mes_text')).toHaveText('Rest now. Drink your tea.');
    await waitForIdle(page);
    await expect(reply.locator('.mes_reasoning')).toHaveText('La rassurer.');
    const extra = await page.evaluate(() => window.SillyTavern.getContext().chat.at(-1).extra);
    expect(extra).not.toHaveProperty('display_text');
    expect(extra.reasoning).toBe('Offer comfort.');
    expect(extra.reasoning_duration).toBe(1234);
    expect(extra.reasoning_display_text).toBe('La rassurer.');
});

test('a swipe can stream while the previous reply finishes saving', async ({ page, server, mock }) => {
    const save = Promise.withResolvers();
    const waiting = Promise.withResolvers();
    await page.route('**/api/chats/save', async (route) => {
        if (route.request().postDataJSON().chat.at(-1).mes === 'First.') {
            waiting.resolve(undefined);
            await save.promise;
        }
        await route.continue();
    });
    replyInTurn(mock, ['First.']);
    await sendMessage(page, 'Where?');
    await waiting.promise;
    const { opened } = holdStream(mock);
    await lastMessage(page).locator('.swipe_right').click();
    const second = await opened;
    save.resolve(undefined);
    await expect.poll(() => page.evaluate(async () => (await import('/script.js')).pendingChatSaves)).toBe(0);
    second.send('Second.');
    second.end();
    await expect(lastMessage(page).locator('.mes_text')).toHaveText('Second.');
    await waitForIdle(page);
    await expect.poll(() => saved(server)?.at(-1)?.swipes).toEqual(['First.', 'Second.']);
});
