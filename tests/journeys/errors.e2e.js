/**
 * The user sees the reason a save, upload or generation failed.
 */
import { test, expect } from '../util/e2e-fixtures.ts';
import { MockServer } from '../util/mock-server.ts';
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
} from './journey-utils.ts';

const greeting = { user: false, mes: SERAPHINA.greetingStart };
const PROVIDER_MESSAGE = 'The mock provider is over its quota.';

test('a refused settings save shows the field error from the server', async ({ page, server, mock }) => {
    connectToMock(server, mock);
    await openConnectedApp(page);
    await page.route('**/api/settings/save', async (route) => {
        const headers = route.request().headers();
        delete headers['content-encoding'];
        await route.continue({ headers, postData: '[1,2]' });
    });
    await page.evaluate(async () => {
        const { saveSettings } = await import('/script.js');
        await saveSettings();
    });
    await expect(page.locator('#toast-container .toast-error .toast-message').first()).toHaveText(
        'Invalid request: body (expected object)',
    );
});

test('chat saves and character imports show the fields refused by the server', async ({ page, server, mock }) => {
    connectToMock(server, mock);
    await openConnectedApp(page);
    await openCharacter(page, SERAPHINA.name);
    const errors = page.locator('#toast-container .toast-error .toast-message');

    await page.route('**/api/chats/save', async (route) => {
        const headers = route.request().headers();
        delete headers['content-encoding'];
        await route.continue({
            headers,
            postData: JSON.stringify({ avatar_url: 'test.png', file_name: 'test', chat: 'bad' }),
        });
    });
    await page.evaluate(() => window.SillyTavern.getContext().saveChat());
    await expect(errors.first()).toHaveText('Invalid request: body.chat (expected array)');

    await page.route('**/api/characters/import', (route) => {
        const body = route.request().postDataBuffer();
        if (!body) throw new Error('Expected character import form');
        return route.continue({ postData: body.toString().replace('name="file_type"', 'name="other_key"') });
    });
    await page
        .locator('#character_import_file')
        .setInputFiles({ name: 'card.json', mimeType: 'application/json', buffer: Buffer.from('{}') });
    await expect(errors.first()).toHaveText('Invalid request: body.file_type (invalid value)');
});

test('a refused automatic folder cover save shows the server error', async ({ page, server, mock }) => {
    connectToMock(server, mock);
    await openConnectedApp(page);
    await page.route('**/api/backgrounds/all', (route) =>
        route.fulfill({ json: { images: [{ filename: 'cover.png' }], config: {} } }),
    );
    await page.route('**/api/backgrounds/folders', (route) =>
        route.fulfill({
            json: {
                folders: [{ id: 7, name: 'Legacy' }],
                imageFolderMap: { 'cover.png': [7] },
            },
        }),
    );
    await page.evaluate(async () => {
        const { getBackgrounds } = await import('/scripts/backgrounds.js');
        await getBackgrounds();
    });
    await expect(page.locator('#toast-container .toast-error .toast-message').first()).toHaveText(
        'Invalid request: body.updates.0.id (expected string)',
    );
});

test('a rejected save or upload shows the limit reported by the server', async ({ page, server, mock }) => {
    connectToMock(server, mock);
    await openConnectedApp(page);
    await openCharacter(page, SERAPHINA.name);

    // Stand in for a large request without building hundreds of MiB of test data.
    const errors = page.locator('#toast-container .toast-error .toast-message');
    /** @param {string} endpoint @param {string} reason */
    const refuse = (endpoint, reason) =>
        page.route('**/api/' + endpoint, (route) =>
            route.fulfill({ status: 413, contentType: 'text/plain', body: reason }),
        );

    await refuse('chats/save', 'Request body exceeds the 256 MiB limit.');
    await page.evaluate(() => window.SillyTavern.getContext().saveChat());
    await expect(errors.first()).toHaveText('Request body exceeds the 256 MiB limit.');
    // Sending the attachment below also saves the message. Let that save succeed.
    await page.unroute('**/api/chats/save');

    const picture = { name: 'large.png', mimeType: 'image/png', buffer: Buffer.from('image') };
    await refuse('characters/import', 'Form field exceeds the 8 MiB limit.');
    await page.locator('#character_import_file').setInputFiles(picture);
    await expect(errors.first()).toHaveText('Form field exceeds the 8 MiB limit.');

    await refuse('backgrounds/upload', 'Uploaded file exceeds the 256 MiB limit.');
    await page.locator('#add_bg_button').setInputFiles(picture);
    await expect(errors.first()).toHaveText('Uploaded file exceeds the 256 MiB limit.');

    await refuse('files/upload', 'Request body exceeds the 500 MiB limit.');
    await page
        .locator('#file_form_input')
        .setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') });
    await sendMessage(page, 'Read these notes.');
    await expect(errors.first()).toHaveText('Request body exceeds the 500 MiB limit.');
});

/**
 * The saved messages of Seraphina's only chat.
 * @param {import('../util/e2e-fixtures.ts').WorkerServer} server
 */
const saved = (server) => withShortGreeting(savedMessages(server, SERAPHINA.chatFolder));

/**
 * Opens Seraphina's chat, with a provider that answers every request with a 429 error.
 * @param {import('@playwright/test').Page} page
 * @param {import('../util/e2e-fixtures.ts').WorkerServer} server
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
    test(`a malformed generation shows the field and never reaches the provider (stream=${stream})`, async ({
        page,
        server,
        mock,
    }) => {
        connectToMock(server, mock, { stream });
        await openConnectedApp(page);
        await openCharacter(page, SERAPHINA.name);
        await page.route('**/api/backends/chat-completions/generate', (route) => {
            const headers = route.request().headers();
            delete headers['content-encoding'];
            return route.continue({
                headers,
                postData: JSON.stringify({ chat_completion_source: 'openai', model: 'test', messages: 42 }),
            });
        });
        await sendMessage(page, 'Are you there?');
        await expect(page.locator('#toast-container .toast-error .toast-message').first()).toHaveText(
            'Invalid request: body.messages (invalid type)',
        );
        await waitForIdle(page);
        expect(mock.generations).toHaveLength(0);
    });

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
