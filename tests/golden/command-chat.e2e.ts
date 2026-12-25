import type { Page } from '@playwright/test';
import { chatRow } from '../../shared/contracts/responses.ts';
import { readChats, replyInTurn } from '../journeys/journey-utils.ts';
import { test, expect, type WorkerServer } from '../util/e2e-fixtures.ts';
import { restoreGoldenData } from './golden-utils.ts';
import { runScript } from './legacy-actions.js';
import { openScriptChat, scriptHosts } from './vite-prompts.ts';

const scenarios = [
    {
        name: 'chat',
        script: [
            '/send return=pipe Meet me at dawn, {{char}}. | /setvar key=sent',
            '/sendas name=Mira compact=true Sunset instead.',
            '/addswipe switch=true Before midnight. | /setvar key=swipe',
            '/sys It starts to rain.',
            '/comment at=-1 Private note.',
            '/hide 1-2 | /messages 1-4 | /setvar key=visible',
            '/unhide 2 | /messages hidden=true names=false 1-4 | /setvar key=all',
            '/message-role at=2 | /setvar key=role',
            '/message-name at=2 | /setvar key=speaker',
        ],
        last: 'speaker',
        replies: [],
    },
    {
        name: 'generation',
        script: [
            '/gen length=32 stop=["END"] trim=true Which direction? | /setvar key=quiet',
            '/genraw length=17 system="Read the map" prefill="Course:" stop=["STOP"] Which way? | /setvar key=raw',
            '/send How far?',
            '/trigger await=true | /messages names=false 3 | /setvar key=answer',
        ],
        last: 'answer',
        replies: ['North. More', 'West.', 'Two miles.'],
    },
    {
        name: 'details',
        script: [
            '/note Watch the sky. | /setvar key=note',
            '/depth -3 | /setvar key=depth',
            '/note-freq 2 | /setvar key=frequency',
            '/note-pos before_scenario | /setvar key=position',
            '/note-role assistant | /setvar key=role',
            '/tokens The moon is rising. | /setvar key=count',
            '/trimtokens limit=3 direction=start The moon is rising. | /setvar key=trimmed',
            '/reasoning-set at=0 collapse=true Check the tide.',
            '/expand-reasoning 0 | /reasoning-toggle | /reasoning-collapse 0',
            '/get-reasoning 0 | /setvar key=thought',
            '/format-reasoning reasoning="Watch the tide." Wait here. | /setvar key=formatted',
            '/getvar formatted | /reasoning-parse | /setvar key=parsed',
            '/getvar formatted | /parse-reasoning return=content | /setvar key=content',
        ],
        last: 'content',
        replies: [],
        check: checkDetails,
    },
    {
        name: 'ask',
        script: [
            '/let rising true',
            '/inject id=tide position=chat depth=0 filter={: /return {{var::rising}} :} The tide is turning.',
            '/listinjects return=object | /setvar key=injections',
            '/note Remember the fog.',
            '/ask name=Mira Which way? | /setvar key=guest',
        ],
        last: 'guest',
        replies: ['Follow the buoy.'],
    },
];

async function checkDetails(page: Page, server: WorkerServer) {
    const { header, messages } = readChats(server, 'Vela')[0];
    expect(chatRow.parse(header).chat_metadata).toMatchObject({
        note_prompt: 'Watch the sky.',
        note_depth: 3,
        note_interval: 2,
        note_position: 2,
        note_role: 2,
    });
    expect(chatRow.parse(messages[0]).extra).toMatchObject({
        reasoning: 'Check the tide.',
        reasoning_type: 'manual',
    });
    await expect(page.locator('details').filter({ hasText: 'Check the tide.' })).toHaveJSProperty('open', false);
}

function saved(server: WorkerServer) {
    const { header, messages } = readChats(server, 'Vela')[0];
    const { tainted, variables } = chatRow.parse(header).chat_metadata ?? {};
    const rows = messages.slice(1).map((message) => {
        const { name, mes, is_user, is_system, extra, swipes, swipe_id } = chatRow.parse(message);
        return { name, mes, is_user, is_system, type: extra?.type, compact: extra?.isSmallSys, swipes, swipe_id };
    });
    return { tainted, variables, rows };
}

async function execute(page: Page, preview: boolean, script: string) {
    if (!preview) return runScript(page, script);
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    await composer.fill(script);
    await composer.press('Enter');
}

for (const [mode, open] of Object.entries(scriptHosts)) {
    for (const { name, script, last, replies, check } of scenarios) {
        test(`saved ${name} command results and requests (${mode})`, async ({ page, server, mock }) => {
            restoreGoldenData(server.dataRoot, mock.url, (settings) => {
                settings.power_user.user_prompt_bias = '';
                // Avoid the background prompt preview writing a variable of its own.
                settings.oai_settings.prompts = settings.oai_settings.prompts.filter(
                    (p) => p.identifier !== 'golden-scene-rules',
                );
            });
            await openScriptChat(page, open);
            const other = readChats(server, 'Mira');
            replyInTurn(mock, replies);
            await execute(page, !open, script.join(' || '));
            await expect.poll(() => saved(server).variables).toHaveProperty(last);
            await check?.(page, server);
            expect(readChats(server, 'Mira')).toEqual(other);
            const requests = mock.generations.map((request) => request.body);
            expect(requests).toHaveLength(replies.length);
            const result = { ...saved(server), requests };
            expect(JSON.stringify(result, null, 4) + '\n').toMatchSnapshot(`command-${name}.json`);
        });
    }
}

test('command reply settings leave the composer ready for the next turn', async ({ page, server, mock }) => {
    restoreGoldenData(server.dataRoot, mock.url);
    await openScriptChat(page, null);
    const saved = page.waitForResponse(
        (response) =>
            response.url().endsWith('/api/settings/save') && response.request().postData()?.includes('Calm') === true,
    );
    await execute(page, true, '/stop-strings ["END"] || /start-reply-with Calm');
    expect((await saved).ok()).toBe(true);
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    await composer.fill('Are we close?');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => mock.generations[0]?.body).toMatchObject({ stop: expect.arrayContaining(['END']) });
});
