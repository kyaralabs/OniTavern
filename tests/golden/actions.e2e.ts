import assert from 'node:assert/strict';
import { test, expect, type WorkerServer } from '../util/e2e-fixtures.ts';
import { holdStream, readChats, replyInTurn, sendPiece } from '../journeys/journey-utils.ts';
import { restoreGoldenData } from './golden-utils.ts';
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

            await continueHiddenMessage(page);
            expect(mock.generations).toHaveLength(4);
            expect(savedReply(server)).toEqual({ ...continued, is_system: true });
        });

        test('stop saves the visible partial reply and disconnects', async ({ page, server, mock }) => {
            restoreGoldenData(server.dataRoot, mock.url, (settings) => {
                settings.power_user.user_prompt_bias = '';
                settings.oai_settings.stream_openai = true;
            });
            await open(page);
            await openChat(page, vela);
            const { opened, closedEarly } = holdStream(mock);
            await sendMessage(page, 'Which way?');
            const partial = 'The tide is';
            const reply = message(page, 2);
            await sendPiece(page, await opened, partial, reply.text, partial);
            await stopGeneration(page);
            expect(await closedEarly).toBe(true);
            await waitForGeneration(page);
            await expect(reply.text).toHaveText(partial);
            await expect.poll(() => savedReply(server).mes).toBe(partial);
            expect(mock.generations).toHaveLength(1);
            const stopped = { request: mock.generations[0].body, saved: savedReply(server) };
            expect(JSON.stringify(stopped, null, 4) + '\n').toMatchSnapshot('generation-stop.json');
        });
    });
}
