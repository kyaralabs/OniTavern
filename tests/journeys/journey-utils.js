/**
 * Shared steps for the journey tests: connect the app to the worker's mock provider, open a character, use the
 * chat like a user does, and read what the server saved.
 *
 * The journeys run on the data of a new install, which has one character: Seraphina.
 */
import fs from 'node:fs';
import path from 'node:path';
import { expect, openApp } from '../util/e2e-fixtures.js';
import { MockServer } from '../util/mock-server.js';

/**
 * The time at which the page's clock starts. It keeps running from there: a frozen clock stops the app's debounced
 * functions, and a generation would never finish.
 */
export const FIXED_NOW = '2025-03-14T15:09:00.000Z';

/** The character of a new install. */
export const SERAPHINA = {
    name: 'Seraphina',
    /** Her chats are saved in chats/<this folder>/ */
    chatFolder: 'default_Seraphina',
    greetingStart: '*You wake with a start',
};

/**
 * Connects the app to the mock provider through the Custom (OpenAI-compatible) source, in the saved settings.
 * Call it before the app loads.
 * @param {import('../util/e2e-fixtures.js').WorkerServer} server
 * @param {MockServer} mock
 * @param {object} [options]
 * @param {boolean} [options.stream] Whether replies are streamed
 */
export function connectToMock(server, mock, { stream = false } = {}) {
    server.changeSettings((settings) => {
        settings.main_api = 'openai';
        Object.assign(settings.oai_settings, {
            chat_completion_source: 'custom',
            custom_url: mock.url,
            custom_model: 'journey-model',
            stream_openai: stream,
        });
        settings.power_user.auto_connect = true;
        // Auto-swipe has no retry limit: a reply its filter rejects would regenerate forever.
        settings.power_user.auto_swipe = false;
        // The summarize extension would send its own requests once a chat is long enough.
        settings.extension_settings.memory.promptInterval = 0;
        // Image generation would poll a Stable Diffusion server that is not there.
        settings.extension_settings.disabledExtensions = ['stable-diffusion'];
    });
}

/**
 * Opens the app with its clock at FIXED_NOW, and waits until it is connected to the provider.
 * @param {import('@playwright/test').Page} page
 */
export async function openConnectedApp(page) {
    await page.clock.setSystemTime(new Date(FIXED_NOW));
    await openApp(page);
    // The status light in the API Connections panel.
    await expect(page.locator('.online_status_indicator')).toHaveClass(/success/, { timeout: 15_000 });
}

/**
 * Opens a character from the character list, like the user does, and waits for its chat.
 * @param {import('@playwright/test').Page} page
 * @param {string} name Character name
 */
export async function openCharacter(page, name) {
    await page.locator('#rightNavDrawerIcon').click();
    await page.locator('#rm_print_characters_block .character_select').filter({ hasText: name }).click();
    await expect(page.locator('#chat .mes').first()).toHaveAttribute('ch_name', name);
}

/**
 * The chat's messages on screen.
 * @param {import('@playwright/test').Page} page
 */
export function messages(page) {
    return page.locator('#chat .mes');
}

/**
 * The last message on screen.
 * @param {import('@playwright/test').Page} page
 */
export function lastMessage(page) {
    return page.locator('#chat .mes.last_mes');
}

/**
 * Sends a message from the input box, like the user does.
 * @param {import('@playwright/test').Page} page
 * @param {string} text Message
 */
export async function sendMessage(page, text) {
    await page.locator('#send_textarea').fill(text);
    await page.locator('#send_but').click();
}

/**
 * Waits until no generation runs: the stop button is gone and the send button is back.
 * @param {import('@playwright/test').Page} page
 */
export async function waitForIdle(page) {
    await expect(page.locator('#mes_stop')).toBeHidden();
    await expect(page.locator('#send_but')).toBeVisible();
}

/**
 * Picks an item of the options menu, left of the input box.
 * @param {import('@playwright/test').Page} page
 * @param {string} name Text of the item
 */
export async function chooseOption(page, name) {
    await page.locator('#options_button').click();
    await page.locator('#options').getByText(name, { exact: true }).click();
}

/**
 * Answers each generation request with the next reply of the list, in order: whole, or in one piece if the request
 * asks for a stream. A request beyond the list gets an error, which shows up in the app and fails the test.
 * @param {MockServer} mock
 * @param {string[]} replies
 */
export function replyInTurn(mock, replies) {
    let next = 0;
    mock.chatHandler = (body, res) => {
        if (next >= replies.length) {
            MockServer.sendJson(res, 500, { error: { message: `Unexpected request #${next + 1}` } });
            return;
        }
        const reply = replies[next++];
        if (body?.stream) {
            const stream = MockServer.startStream(res);
            stream.send(reply);
            stream.end();
        } else {
            MockServer.sendJson(res, 200, MockServer.completion(reply, { model: body?.model }));
        }
    };
}

/**
 * @typedef {object} HeldStream A streamed reply that the test writes piece by piece.
 * @property {any} body The request body
 * @property {(text: string) => void} send Sends a piece of the reply
 * @property {() => void} end Ends the reply
 */

/**
 * Answers the next generation with a streamed reply that the test controls: nothing is sent until the test calls
 * `send` or `end` on the stream that `opened` gives.
 * @param {MockServer} mock
 * @returns {{ opened: Promise<HeldStream>, closedEarly: Promise<boolean> }} `closedEarly` resolves when the
 * connection closes: true if it closed before the reply ended, as when the app aborts the request.
 */
export function holdStream(mock) {
    /** @type {(stream: HeldStream) => void} */
    let resolveOpened = () => {};
    /** @type {(early: boolean) => void} */
    let resolveClosed = () => {};
    const opened = new Promise((resolve) => (resolveOpened = resolve));
    const closedEarly = new Promise((resolve) => (resolveClosed = resolve));
    mock.chatHandler = (body, res) =>
        new Promise((resolve) => {
            let ended = false;
            res.on('close', () => {
                resolveClosed(!ended);
                resolve();
            });
            const stream = MockServer.startStream(res);
            resolveOpened({
                body,
                send: stream.send,
                end: () => {
                    ended = true;
                    stream.end();
                },
            });
        });
    return { opened, closedEarly };
}

/**
 * Sends a piece of a held streamed reply, and waits until the message shows the reply so far.
 *
 * The app redraws a streaming message at most once per frame of its "Streaming FPS" (30 by default), and skips the
 * redraw for a piece that arrives sooner than that after the previous redraw: that piece shows only with the next
 * one. While the piece is not shown, this moves the page's clock a second ahead and sends an empty piece, as
 * providers do, so that the next redraw is not skipped. It fails if the reply so far never shows.
 * @param {import('@playwright/test').Page} page
 * @param {HeldStream} stream
 * @param {string} text Piece of the reply
 * @param {import('@playwright/test').Locator} shown Text of the message being streamed
 * @param {string} expected What it should show once the piece is in
 */
export async function sendPiece(page, stream, text, shown, expected) {
    stream.send(text);
    await expect(async () => {
        try {
            await expect(shown).toHaveText(expected, { timeout: 250 });
        } catch (error) {
            await page.clock.fastForward(1000);
            stream.send('');
            throw error;
        }
    }).toPass({ timeout: 10_000 });
}

/**
 * The chat files of a character, as the server saved them.
 * @param {import('../util/e2e-fixtures.js').WorkerServer} server
 * @param {string} folder Chat folder of the character
 * @returns {{ file: string, header: any, messages: any[] }[]} One entry per chat, by file name
 */
export function readChats(server, folder) {
    const dir = path.join(server.userDir, 'chats', folder);
    if (!fs.existsSync(dir)) {
        return [];
    }
    return fs
        .readdirSync(dir)
        .filter((file) => file.endsWith('.jsonl'))
        .sort()
        .map((file) => {
            const lines = fs
                .readFileSync(path.join(dir, file), 'utf8')
                .split('\n')
                .filter((line) => line.trim())
                .map((line) => JSON.parse(line));
            return { file, header: lines[0], messages: lines.slice(1) };
        });
}

/**
 * The saved messages of a character's only chat, reduced to who said what.
 * @param {import('../util/e2e-fixtures.js').WorkerServer} server
 * @param {string} folder Chat folder of the character
 * @returns {{ user: boolean, mes: string, swipes?: string[], swipe_id?: number }[] | null} null if there is not
 * exactly one chat
 */
export function savedMessages(server, folder) {
    const chats = readChats(server, folder);
    if (chats.length !== 1) {
        return null;
    }
    return chats[0].messages.map(summarize);
}

/**
 * Who said what in a saved message, with its swipes if it has more than one.
 * @param {any} message Saved message
 */
export function summarize(message) {
    /** @type {{ user: boolean, mes: string, swipes?: string[], swipe_id?: number }} */
    const result = { user: !!message.is_user, mes: message.mes };
    if (Array.isArray(message.swipes) && message.swipes.length > 1) {
        result.swipes = message.swipes;
        result.swipe_id = message.swipe_id;
    }
    return result;
}

/**
 * Shortens the greeting of a saved chat, to keep the expectations readable.
 * @template {{ mes: string }} T
 * @param {T[] | null} saved Saved messages
 * @returns {T[] | undefined}
 */
export function withShortGreeting(saved) {
    return saved?.map((m, i) =>
        i === 0 && m.mes.startsWith(SERAPHINA.greetingStart) ? { ...m, mes: SERAPHINA.greetingStart } : m,
    );
}
