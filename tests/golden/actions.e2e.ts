import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, waitForApp, type WorkerServer } from '../util/e2e-fixtures.ts';
import { holdStream, readChats, replyInTurn, sendPiece } from '../journeys/journey-utils.ts';
import { MockServer } from '../util/mock-server.ts';
import { restoreGoldenData, type GoldenSettings } from './golden-utils.ts';
import {
    chooseMessageAction,
    chooseReplyAction,
    editPreviewMessage,
    openPreviewChat,
    sendPreviewMessage,
} from './preview-actions.ts';
import {
    chooseOption,
    continueHiddenMessage,
    message,
    openChat,
    openGoldenApp,
    sendMessage,
    stopGeneration,
    swipeRight,
    waitForGeneration,
} from './legacy-actions.js';
import { openGoldenAppWithVite } from './vite-prompts.ts';

const vela = { avatar: 'Vela.png', chat: 'Vela - 2025-07-01@09h00m00s' };
const partial = 'The tide is';

function enableStreaming(settings: GoldenSettings) {
    settings.power_user.user_prompt_bias = '';
    settings.oai_settings.stream_openai = true;
}

function savedReply(server: WorkerServer) {
    const { header, messages } = readChats(server, 'Vela')[0];
    const { tainted, lastInContextMessageId } = header.chat_metadata;
    const reply = messages.at(-1);
    assert(reply, 'Expected a saved reply');
    const { mes, swipe_id, swipes, is_system, extra } = reply;
    return {
        count: messages.length,
        tainted,
        lastInContextMessageId,
        mes,
        swipe_id,
        swipes,
        is_system,
        model: extra.model,
    };
}

type SavedReply = ReturnType<typeof savedReply>;

function checkActions(mock: MockServer, swipe: SavedReply, regenerated: SavedReply, continued: SavedReply) {
    const requests = mock.generations.map((request) => request.body);
    expect(requests).toHaveLength(4);
    expect(requests[1]).toEqual(requests[0]);
    expect(requests[2]).toEqual(requests[0]);
    const actions = {
        originalRequest: requests[0],
        swipe,
        regenerated,
        continueRequest: requests[3],
        continued,
    };
    expect(JSON.stringify(actions, null, 4) + '\n').toMatchSnapshot('generation-actions.json');
}

async function checkStopped(server: WorkerServer, mock: MockServer) {
    await expect.poll(() => savedReply(server).mes).toBe(partial);
    expect(mock.generations).toHaveLength(1);
    const stopped = { request: mock.generations[0].body, saved: savedReply(server) };
    expect(JSON.stringify(stopped, null, 4) + '\n').toMatchSnapshot('generation-stop.json');
}

for (const [mode, open] of Object.entries({ native: openGoldenApp, Vite: openGoldenAppWithVite })) {
    test.describe(`Generation actions (${mode})`, () => {
        test('swipe, regenerate and continue an edited reply', async ({ page, server, mock }) => {
            restoreGoldenData(server.dataRoot, mock.url, (settings) => {
                settings.power_user.user_prompt_bias = '';
            });
            await open(page);
            await openChat(page, vela);
            replyInTurn(mock, ['Fog.', 'Wind.', 'Clouds.', 'Bring a coat.']);
            const reply = message(page, 2);

            async function saved(text: string) {
                await expect(reply.text).toHaveText(text);
                await waitForGeneration(page);
                await expect.poll(() => savedReply(server).mes).toBe(text);
                return savedReply(server);
            }

            await sendMessage(page, 'What is coming?');
            await saved('Fog.');
            await swipeRight(page);
            const swipe = await saved('Wind.');
            await chooseOption(page, 'Regenerate');
            const regenerated = await saved('Clouds.');

            // The prompt-only regex changes [[redacted]] to rain for the provider alone.
            await reply.edit('Heavy [[redacted]].');
            await chooseOption(page, 'Continue');
            const continued = await saved('Heavy [[redacted]]. Bring a coat.');
            checkActions(mock, swipe, regenerated, continued);

            await continueHiddenMessage(page);
            expect(mock.generations).toHaveLength(4);
            expect(savedReply(server)).toEqual({ ...continued, is_system: true });
        });

        test('stop saves the visible partial reply and disconnects', async ({ page, server, mock }) => {
            restoreGoldenData(server.dataRoot, mock.url, enableStreaming);
            await open(page);
            await openChat(page, vela);
            const { opened, closedEarly } = holdStream(mock);
            await sendMessage(page, 'Which way?');
            const reply = message(page, 2);
            await sendPiece(page, await opened, partial, reply.text, partial);
            await stopGeneration(page);
            expect(await closedEarly).toBe(true);
            await waitForGeneration(page);
            await expect(reply.text).toHaveText(partial);
            await checkStopped(server, mock);
        });
    });
}

test('swipe, regenerate and continue an edited reply at /next', async ({ page, server, mock }) => {
    restoreGoldenData(server.dataRoot, mock.url, (settings) => {
        settings.power_user.user_prompt_bias = '';
    });
    await openPreviewChat(page, vela.chat);
    replyInTurn(mock, ['Fog.', 'Wind.', 'Clouds.', 'Bring a coat.']);
    const reply = page.getByRole('article').nth(2);

    async function saved(text: string) {
        await expect(reply).toContainText(text);
        await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeHidden();
        await expect(page.getByText('Saving…', { exact: true })).toBeHidden();
        await expect.poll(() => savedReply(server).mes).toBe(text);
        return savedReply(server);
    }

    await sendPreviewMessage(page, 'What is coming?');
    await saved('Fog.');
    await page.getByRole('button', { name: 'New swipe' }).click();
    const swipe = await saved('Wind.');
    await page.getByRole('button', { name: 'Previous swipe' }).click();
    expect((await saved('Fog.')).swipe_id).toBe(0);
    await page.getByRole('button', { name: 'Next swipe' }).click();
    expect(await saved('Wind.')).toEqual(swipe);
    await chooseReplyAction(page, 'Regenerate');
    const regenerated = await saved('Clouds.');
    await editPreviewMessage(reply, 'Heavy [[redacted]].');
    await saved('Heavy [[redacted]].');
    await chooseReplyAction(page, 'Continue');
    const continued = await saved('Heavy [[redacted]]. Bring a coat.');
    checkActions(mock, swipe, regenerated, continued);

    await chooseMessageAction(reply, 'Hide from prompt');
    await expect.poll(() => savedReply(server)).toEqual({ ...continued, is_system: true });
    await page.getByRole('button', { name: 'Reply actions' }).click();
    await expect(page.getByRole('menuitem', { name: 'Continue' })).toBeDisabled();
    await expect(page.getByRole('menuitem', { name: 'Regenerate' })).toBeDisabled();
});

function offerTwoReplies(mock: MockServer) {
    const first = '<think>\nCheck the tide.\n</think>\n\nNorth.';
    const thought = '<think>\nCheck the wind.\n</think>\n\n';
    mock.chatHandler = (body, res) => {
        if (body?.stream) {
            const reply = MockServer.startStream(res);
            const choice = (index: number, content: string) => ({ index, delta: { content } });
            res.write(`data: ${JSON.stringify({ choices: [choice(1, thought)] })}\n\n`);
            res.write(`data: ${JSON.stringify({ choices: [choice(0, first), choice(1, 'East')] })}\n\n`);
            reply.end();
        } else {
            MockServer.sendJson(res, 200, {
                choices: [first, thought + 'East'].map((content, index) => ({ index, message: { content } })),
            });
        }
    };
}

for (const stream of [false, true]) {
    test(`multiple replies at /next become saved swipes (stream=${stream})`, async ({ page, server, mock }) => {
        restoreGoldenData(server.dataRoot, mock.url, (settings) => {
            settings.power_user.user_prompt_bias = '';
            settings.power_user.trim_sentences = true;
            settings.oai_settings.n = 2;
            settings.oai_settings.stream_openai = stream;
        });
        await openPreviewChat(page, vela.chat);
        offerTwoReplies(mock);
        await sendPreviewMessage(page, 'Which way?');
        await expect.poll(() => savedReply(server).swipes).toEqual(['North.', 'East']);
        expect(mock.generations[0].body).toMatchObject({ n: 2, stream });
        expect(savedReply(server).swipe_id).toBe(0);
        await page.reload();
        const reasoning = page.getByRole('article').last().locator('details');
        await expect(reasoning).toContainText('Check the tide.');
        await page.getByRole('button', { name: 'Next swipe' }).click();
        await expect(reasoning).toContainText('Check the wind.');
        await expect.poll(() => savedReply(server).mes).toBe('East');

        replyInTurn(mock, ['of the harbour.']);
        await chooseReplyAction(page, 'Continue');
        await expect.poll(() => savedReply(server).swipes).toEqual(['North.', 'East of the harbour.']);
        expect(mock.generations).toHaveLength(2);
        expect(mock.generations[1].body).not.toHaveProperty('n');
    });
}

test('a streamed reasoning block at /next stays separate from the reply after reload', async ({
    page,
    server,
    mock,
}) => {
    restoreGoldenData(server.dataRoot, mock.url, enableStreaming);
    await openPreviewChat(page, vela.chat);
    const { opened } = holdStream(mock);
    await sendPreviewMessage(page, 'Which way?');
    const stream = await opened;
    stream.send('<think>\nCheck the compass.');
    const reply = page.getByRole('article').last();
    await expect(reply.locator('details')).toContainText('Check the compass.');
    // Sentence trimming must not cut back to the period inside the thought.
    stream.send('\n</think>\n\nNorth');
    stream.end();
    await expect.poll(() => savedReply(server).mes).toBe('North');
    await page.reload();
    await expect(reply.locator('details')).toContainText('Check the compass.');
    await expect(reply).toContainText('North');
});

test('Stop on a phone at /next keeps the streamed reply after reload and handoff to /', async ({
    page,
    server,
    mock,
}) => {
    restoreGoldenData(server.dataRoot, mock.url, enableStreaming);
    await page.setViewportSize({ width: 390, height: 844 });
    await openPreviewChat(page, vela.chat);
    const { opened, closedEarly } = holdStream(mock);
    await sendPreviewMessage(page, 'Which way?');
    const stream = await opened;
    const reply = page.getByRole('article').nth(2);
    stream.send('The tide');
    await expect(reply).toContainText('The tide');
    stream.send(' is');
    await expect(reply).toContainText(partial);
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    expect(await closedEarly).toBe(true);
    await checkStopped(server, mock);
    await expect(page.getByText('Saving…', { exact: true })).toBeHidden();
    await page.reload();
    await expect(reply).toContainText(partial);
    await page.getByRole('button', { name: 'Menu' }).click();
    await page.getByRole('menuitem', { name: 'Settings' }).click();
    await page.getByRole('link', { name: 'Open current interface', exact: true }).click();
    await expect(page).toHaveURL('/');
    await waitForApp(page);
    await openChat(page, vela);
    await expect(message(page, 1).text).toHaveText('Which way?');
    await expect(message(page, 2).text).toHaveText(partial);
});

test('a file and an image at /next reach the provider and reopen with the message', async ({ page, server, mock }) => {
    restoreGoldenData(server.dataRoot, mock.url, (settings) => {
        settings.power_user.user_prompt_bias = '';
        settings.oai_settings.media_inlining = true;
    });
    await openPreviewChat(page, vela.chat);
    const sketch = fs.readFileSync(path.join(server.userDir, 'user/images/Mira/sketch.png'));
    await page.getByLabel('Attach images or files', { exact: true }).setInputFiles([
        { name: 'tide.txt', mimeType: 'text/plain', buffer: Buffer.from('High tide at noon.') },
        { name: 'sketch.png', mimeType: 'image/png', buffer: sketch },
    ]);
    replyInTurn(mock, ['Wait until noon.']);
    await sendPreviewMessage(page, 'When can we sail?');
    await expect.poll(() => savedReply(server).mes).toBe('Wait until noon.');
    const sent = mock.generations[0].body?.messages?.findLast((message) => message.role === 'user');
    expect(sent?.content).toEqual([
        { type: 'text', text: 'Ivy: High tide at noon.\n\nWhen can we sail?' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,' + sketch.toString('base64'), detail: 'auto' } },
    ]);
    expect(readChats(server, 'Vela')[0].messages[1]).toMatchObject({
        mes: 'When can we sail?',
        extra: { files: [{ name: 'tide.txt' }], media: [{ type: 'image', title: 'sketch.png', source: 'upload' }] },
    });
    await page.reload();
    const turn = page.getByRole('article').nth(1);
    await expect(turn.getByRole('link', { name: 'tide.txt' })).toBeVisible();
    await expect(turn.getByRole('img', { name: 'sketch.png' })).toHaveJSProperty('naturalWidth', 8);
});

test('an unreadable upload at /next keeps the draft even with image inlining off', async ({ page, server, mock }) => {
    restoreGoldenData(server.dataRoot, mock.url, (settings) => {
        settings.oai_settings.media_inlining = false;
    });
    await openPreviewChat(page, vela.chat);
    await page.route('**/user/images/Vela/*', (route) => route.fulfill({ status: 404 }));
    await page
        .getByLabel('Attach images or files', { exact: true })
        .setInputFiles(path.join(server.userDir, 'user/images/Mira/sketch.png'));
    await sendPreviewMessage(page, 'Which way?');
    await expect(page.getByRole('alert')).toContainText('sketch.png');
    await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue('Which way?');
    await expect(page.getByRole('button', { name: 'Remove sketch.png' })).toBeEnabled();
    expect(savedReply(server).count).toBe(1);
    expect(mock.generations).toHaveLength(0);
});

test('a chat loaded without its revision at /next cannot be sent or saved', async ({ page, server, mock }) => {
    restoreGoldenData(server.dataRoot, mock.url);
    const writes: string[] = [];
    page.on('request', (request) => {
        if (/\/api\/chats\/(save|patch)$/.test(request.url())) writes.push(request.url());
    });
    await page.route('**/api/chats/get', async (route) => {
        const response = await route.fetch();
        await route.fulfill({ json: await response.json() });
    });
    await openPreviewChat(page, vela.chat);
    await expect(page.getByRole('alert')).toContainText('Could not open this chat');
    await expect(page.getByRole('textbox', { name: 'Message' })).toHaveCount(0);
    expect(writes).toEqual([]);
    expect(mock.generations).toHaveLength(0);
});

test('a provider error at /next keeps the user turn and allows the next send', async ({ page, server, mock }) => {
    restoreGoldenData(server.dataRoot, mock.url, (settings) => {
        settings.power_user.user_prompt_bias = '';
    });
    const file = path.join(server.userDir, 'chats', 'Vela', vela.chat + '.jsonl');
    const [header, first] = fs.readFileSync(file, 'utf8').split('\n');
    const original = Array<string>(36).fill(first);
    // A translated greeting must keep its original prompt and display text across both saves.
    original[0] = JSON.stringify({
        name: 'Vela',
        mes: 'Hold still, {{user}}.',
        extra: { display_text: 'Wait, <USER>.' },
    });
    fs.writeFileSync(file, [header, ...original].join('\r\n'));
    await page.setViewportSize({ width: 390, height: 844 });
    await openPreviewChat(page, vela.chat);
    mock.chatHandler = (_body, res) => MockServer.sendJson(res, 429, { error: { message: 'Please slow down.' } });
    const refuse = mock.chatHandler;
    await sendPreviewMessage(page, 'Are you there?');
    await expect(page.getByRole('alert')).toContainText('Could not generate');
    expect(savedReply(server).mes).toBe('Are you there?');
    mock.chatHandler = (_body, res) =>
        MockServer.sendJson(res, 200, { choices: [{ message: { content: [{ type: 'text', text: 'Yes.' }] } }] });
    const patch = page.waitForRequest('**/api/chats/patch');
    await sendPreviewMessage(page, 'And now?\nHave you heard from the lighthouse keeper?');
    expect((await patch).postDataJSON().offset).toBe(37);
    await expect.poll(() => savedReply(server).mes).toBe('Yes.');
    await expect(page.getByRole('article').last()).toBeInViewport();
    expect(fs.readFileSync(file, 'utf8').split(/\r?\n/).slice(1, 37)).toEqual(original);
    expect(mock.generations).toHaveLength(2);

    const before = fs.readFileSync(file, 'utf8');
    mock.chatHandler = refuse;
    await chooseReplyAction(page, 'Regenerate');
    await expect(page.getByRole('alert')).toContainText('Could not generate');
    await expect(page.getByRole('article').last()).toContainText('Yes.');
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
});

test('retrying a failed save at /next finishes in its original chat after switching', async ({
    page,
    server,
    mock,
}) => {
    restoreGoldenData(server.dataRoot, mock.url, enableStreaming);
    await openPreviewChat(page, vela.chat);
    const { opened } = holdStream(mock);
    await sendPreviewMessage(page, 'What can you see?');
    const stream = await opened;
    await page.route('**/api/chats/save', (route) => route.fulfill({ status: 503 }), { times: 1 });
    stream.send('A ship.');
    stream.end();
    await expect(page.getByRole('alert')).toContainText('Could not save');
    expect(savedReply(server).mes).toBe('What can you see?');

    const other = readChats(server, 'Mira');
    const resume = Promise.withResolvers<void>();
    await page.route('**/api/chats/save', async (route) => {
        await resume.promise;
        await route.continue();
    });
    const retry = page.waitForRequest('**/api/chats/save');
    await page.getByRole('button', { name: 'Retry save' }).click();
    await retry;
    await page.getByRole('button', { name: 'Chats', exact: true }).click();
    await page.getByRole('link', { name: 'Mira - 2025-06-01@18h30m00s' }).click();
    await expect(page.getByRole('article').first()).toContainText('The ferry is not coming tonight');
    await expect(page.getByRole('link', { name: 'Open current interface' })).toHaveAttribute('href', '/');
    await expect(page.getByText('Use the current interface for')).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Message' })).toHaveCount(0);
    resume.resolve();
    await expect.poll(() => savedReply(server).mes).toBe('A ship.');
    expect(readChats(server, 'Mira')).toEqual(other);
    expect(mock.generations).toHaveLength(1);
});
