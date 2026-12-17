import { test, expect, openApp } from '../util/e2e-fixtures.js';

test.describe('/addswipe without chat reload', () => {
    test.beforeEach(({ page }) => openApp(page));

    test('adds swipes in place without reloading the chat', async ({ page }) => {
        const result = await page.evaluate(async () => {
            const { newAssistantChat } = await import('/script.js');
            const ctx = window.SillyTavern.getContext();
            const commands = ctx.SlashCommandParser.commands;
            const args = { quiet: 'true' };
            const chat = ctx.chat;

            await newAssistantChat({ temporary: true });
            const message = {
                name: 'Assistant',
                is_user: false,
                is_system: false,
                send_date: '2025-01-01T00:00:00.000Z',
                mes: 'Original greeting',
                extra: {},
            };
            chat.push(message);
            ctx.addOneMessage(message);
            const mesId = chat.length - 1;
            const mesDiv = /** @type {HTMLElement} */ (document.querySelector(`.mes[mesid="${mesId}"]`));
            // A full chat reload replaces the message elements, so element identity
            // and ad-hoc DOM state prove the chat was updated in place.
            mesDiv.dataset.tempUiState = 'alive';
            const domAlive = () => mesDiv.isConnected && mesDiv.dataset.tempUiState === 'alive';
            const counter = () =>
                document
                    .querySelector(`.mes[mesid="${mesId}"] .swipes-counter`)
                    ?.textContent?.replace(/\u200b/g, '')
                    ?.trim();

            // The command's callback awaits all of its work: the swipe with its animation, the swipe counter and the
            // save. All it leaves for later is a debounced save, which does nothing for a temporary chat. So a chat
            // reload caused by the command would have happened by the time the callback returns.
            const noSwitch = {
                returned: await commands.addswipe.callback(/** @type {any} */ ({ ...args }), 'Added swipe A'),
            };
            Object.assign(noSwitch, {
                swipes: chat[mesId].swipes.length,
                swipeId: chat[mesId].swipe_id,
                mes: chat[mesId].mes,
                domAlive: domAlive(),
                counter: counter(),
            });

            const warnings = [];
            const toastr = /** @type {any} */ (window.toastr);
            const origWarning = toastr.warning;
            toastr.warning = (msg, ...rest) => {
                warnings.push(String(msg));
                return origWarning.call(toastr, msg, ...rest);
            };
            const preSwitchState = {
                len: chat.length,
                last: {
                    name: chat[chat.length - 1]?.name,
                    is_user: chat[chat.length - 1]?.is_user,
                    is_system: chat[chat.length - 1]?.is_system,
                    mes: chat[chat.length - 1]?.mes?.slice(0, 30),
                },
            };
            const withSwitch = {
                returned: await commands.addswipe.callback(
                    /** @type {any} */ ({ ...args, switch: 'true' }),
                    'Added swipe B',
                ),
            };
            toastr.warning = origWarning;
            withSwitch.debug = { preSwitchState, warnings };
            Object.assign(withSwitch, {
                swipes: chat[mesId].swipes.length,
                swipeId: chat[mesId].swipe_id,
                mes: chat[mesId].mes,
                domAlive: domAlive(),
                counter: counter(),
                visibleText: document.querySelector(`.mes[mesid="${mesId}"] .mes_text`)?.textContent?.trim(),
            });

            return { noSwitch, withSwitch };
        });

        expect(result.noSwitch.returned).toBe('1');
        expect(result.noSwitch.swipes).toBe(2);
        expect(result.noSwitch.swipeId).toBe(0);
        expect(result.noSwitch.mes).toBe('Original greeting');
        expect(result.noSwitch.domAlive).toBe(true);
        expect(result.noSwitch.counter).toBe('1/2');

        expect(result.withSwitch.returned, JSON.stringify(result.withSwitch.debug)).toBe('2');
        expect(result.withSwitch.swipes).toBe(3);
        expect(result.withSwitch.swipeId).toBe(2);
        expect(result.withSwitch.mes).toBe('Added swipe B');
        expect(result.withSwitch.domAlive).toBe(true);
        expect(result.withSwitch.counter).toBe('3/3');
        expect(result.withSwitch.visibleText).toBe('Added swipe B');
    });
});
