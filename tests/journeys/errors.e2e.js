/**
 * A provider that answers with an error: the user is told, keeps their message, and can send again.
 */
import { test, expect } from '../util/e2e-fixtures.js';
import { MockServer } from '../util/mock-server.js';
import {
    SERAPHINA,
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
const PROVIDER_MESSAGE = 'The mock provider is over its quota.';

/**
 * The saved messages of Seraphina's only chat.
 * @param {import('../util/e2e-fixtures.js').WorkerServer} server
 */
const saved = (server) => withShortGreeting(savedMessages(server, SERAPHINA.chatFolder));

/**
 * Opens Seraphina's chat, with a provider that answers every request with a 429 error.
 * @param {import('@playwright/test').Page} page
 * @param {import('../util/e2e-fixtures.js').WorkerServer} server
 * @param {MockServer} mock
 * @param {boolean} stream Whether replies are streamed
 */
async function openWithFailingProvider(page, server, mock, stream) {
    connectToMock(server, mock, { stream });
    await openConnectedApp(page);
    await openCharacter(page, SERAPHINA.name);
    mock.chatHandler = (_body, res) => {
        MockServer.sendJson(res, 429, { error: { message: PROVIDER_MESSAGE, type: 'rate_limit_exceeded' } });
    };
}

for (const stream of [false, true]) {
    test(`a provider error is shown, the message stays, and sending again works (${stream ? 'streamed' : 'not streamed'})`, async ({
        page,
        server,
        mock,
    }) => {
        await openWithFailingProvider(page, server, mock, stream);
        await sendMessage(page, 'Are you there?');

        // The provider's own message, not only the HTTP status.
        const toast = page.locator('#toast-container .toast-error', { hasText: PROVIDER_MESSAGE });
        await expect(toast).toBeVisible();
        await waitForIdle(page);

        // The user's message stays, with no reply after it.
        await expect(messages(page)).toHaveCount(2);
        await expect(lastMessage(page)).toHaveAttribute('is_user', 'true');
        await expect(lastMessage(page).locator('.mes_text')).toHaveText('Are you there?');
        await expect.poll(() => saved(server)).toEqual([greeting, { user: true, mes: 'Are you there?' }]);

        // Once the provider is back, sending with an empty input gets a reply to the same message.
        replyInTurn(mock, ['I am here.']);
        await page.locator('#send_but').click();
        await expect(lastMessage(page).locator('.mes_text')).toHaveText('I am here.');
        await waitForIdle(page);
        await expect(messages(page)).toHaveCount(3);
        expect(mock.generations).toHaveLength(2);
        expect(mock.generations[1].body.messages.at(-1)).toMatchObject({ role: 'user', content: 'Are you there?' });
        await expect
            .poll(() => saved(server))
            .toEqual([greeting, { user: true, mes: 'Are you there?' }, { user: false, mes: 'I am here.' }]);
    });
}
