/**
 * Streamed replies: shown piece by piece as the provider sends them, and stopped by the user midway. The mock
 * provider sends each piece only when the test says so, so nothing depends on timing.
 */
import { test, expect } from '../util/e2e-fixtures.js';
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
} from './journey-utils.js';

const greeting = { user: false, mes: SERAPHINA.greetingStart };

test.beforeEach(async ({ page, server, mock }) => {
    connectToMock(server, mock, { stream: true });
    await openConnectedApp(page);
    await openCharacter(page, SERAPHINA.name);
});

/**
 * The saved messages of Seraphina's only chat.
 * @param {import('../util/e2e-fixtures.js').WorkerServer} server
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
