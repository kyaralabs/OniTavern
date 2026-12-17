import { test, expect, openApp } from '../util/e2e-fixtures.js';

function createEditableReasoningMessageHtml({
    detailsAttributes = 'data-has-content="false"',
    includeMessageContainers = false,
    includeMessageEditControls = false,
} = {}) {
    const messageContainers = includeMessageContainers
        ? `
                        <div class="mes_text"></div>
                        <div class="mes_media_wrapper"></div>
                        <div class="mes_file_wrapper"></div>`
        : '';
    const messageEditControls = includeMessageEditControls
        ? `
                            <div class="mes_edit_done menu_button edit_button">Done message</div>
                            <div class="mes_edit_cancel menu_button edit_button">Cancel message</div>`
        : '';
    const messageButtons = includeMessageEditControls
        ? `
                        <div class="mes_buttons" style="display: flex;"></div>
                        <div class="mes_bias"></div>`
        : '';

    return `
                <div class="mes reasoning" mesid="0" data-reasoning-state="done">
                    <div class="mes_block">
                        ${messageButtons}
                        <div class="mes_edit_buttons" style="display: inline-flex;">
                            <div class="mes_edit_add_reasoning menu_button">Add reasoning</div>${messageEditControls}
                        </div>${messageContainers}
                        <details class="mes_reasoning_details"${detailsAttributes ? ` ${detailsAttributes}` : ''}>
                            <summary class="mes_reasoning_summary">
                                <div class="mes_reasoning_header">
                                    <span class="mes_reasoning_header_title">Thought for some time</span>
                                </div>
                                <div class="mes_reasoning_actions">
                                    <div class="mes_button edit_button mes_reasoning_edit">Edit</div>
                                    <div class="mes_reasoning_edit_done menu_button edit_button">Done</div>
                                    <div class="mes_reasoning_edit_cancel menu_button edit_button">Cancel</div>
                                </div>
                            </summary>
                            <div class="mes_reasoning"></div>
                        </details>
                    </div>
                </div>
            `;
}

/** A chat message whose reasoning is only whitespace. */
const WHITESPACE_REASONING_MESSAGE = { extra: { reasoning: '\n' }, name: 'Ilo', mes: 'Foo' };

/**
 * Replaces the chat with the given message elements.
 * @param {import('@playwright/test').Page} page
 * @param {string} messageHtml Message elements
 * @param {object} options
 * @param {object} options.message Only chat message, at index 0
 * @param {boolean} options.showHidden Whether the chat shows hidden reasoning
 */
async function showMessage(page, messageHtml, { message, showHidden }) {
    await page.evaluate(
        ({ messageHtml, message, showHidden }) => {
            const context = window.SillyTavern.getContext();
            const chat = document.getElementById('chat');
            context.chat.length = 0;
            context.chat.push(message);
            if (showHidden) {
                chat.setAttribute('data-show-hidden-reasoning', 'true');
            } else {
                chat.removeAttribute('data-show-hidden-reasoning');
            }
            chat.innerHTML = messageHtml;
        },
        { messageHtml, message, showHidden },
    );
}

/**
 * Clicks an element the way the app's own code does, with HTMLElement.click(), so that its click handlers run
 * whether or not the element is visible.
 * @param {import('@playwright/test').Locator} locator
 */
async function click(locator) {
    await locator.evaluate((element) => /** @type {HTMLElement} */ (element).click());
}

/**
 * Edits whitespace-only reasoning into a new value, and waits until the edit is saved and shown.
 * @param {import('@playwright/test').Page} page
 * @param {string} newReasoning New reasoning
 */
async function replaceWhitespaceReasoning(page, newReasoning) {
    await showMessage(page, createEditableReasoningMessageHtml({ includeMessageContainers: true }), {
        message: WHITESPACE_REASONING_MESSAGE,
        showHidden: true,
    });
    const chat = page.locator('#chat');
    const textareas = chat.locator('.reasoning_edit_textarea');

    await click(chat.locator('.mes_edit_add_reasoning'));
    await textareas.evaluate((/** @type {HTMLTextAreaElement} */ textarea, value) => {
        textarea.value = value;
    }, newReasoning);
    // "Done" saves the chat before it shows the new reasoning, then emits MESSAGE_REASONING_EDITED.
    await chat.locator('.mes_reasoning_edit_done').evaluate(async (/** @type {HTMLElement} */ button) => {
        const { eventSource, eventTypes } = window.SillyTavern.getContext();
        const edited = new Promise((resolve) => eventSource.once(eventTypes.MESSAGE_REASONING_EDITED, resolve));
        button.click();
        await edited;
    });

    return { details: chat.locator('.mes_reasoning_details'), textareas };
}

test.describe('Reasoning hidden blocks', () => {
    // The app registers the reasoning click handlers once at startup. The tests do not call initReasoning() again:
    // it would register them twice, so each click would run twice.
    test.beforeEach(({ page }) => openApp(page));

    test('keeps unrelated hidden reasoning blocks hidden while another block is being edited', async ({ page }) => {
        const result = await page.evaluate(() => {
            const chat = document.getElementById('chat');
            if (!chat) {
                throw new Error('Missing #chat container');
            }

            chat.removeAttribute('data-show-hidden-reasoning');
            chat.innerHTML = `
                <div class="mes reasoning" mesid="1">
                    <details class="mes_reasoning_details" data-has-content="false">
                        <summary class="mes_reasoning_summary">
                            <div class="mes_reasoning_header">
                                <span class="mes_reasoning_header_title">Thought for some time</span>
                            </div>
                        </summary>
                        <div class="mes_reasoning_actions">
                            <button class="mes_button edit_button mes_reasoning_edit">Edit</button>
                            <button class="mes_button mes_reasoning_edit_done">Done</button>
                            <button class="mes_button mes_reasoning_edit_cancel">Cancel</button>
                        </div>
                        <div class="mes_reasoning"></div>
                    </details>
                </div>
                <div class="mes reasoning" mesid="2">
                    <details class="mes_reasoning_details" data-has-content="false">
                        <summary class="mes_reasoning_summary">
                            <div class="mes_reasoning_header">
                                <span class="mes_reasoning_header_title">Thought for some time</span>
                            </div>
                        </summary>
                        <div class="mes_reasoning_actions">
                            <button class="mes_button edit_button mes_reasoning_edit">Edit</button>
                            <button class="mes_button mes_reasoning_edit_done">Done</button>
                            <button class="mes_button mes_reasoning_edit_cancel">Cancel</button>
                        </div>
                        <div class="mes_reasoning"></div>
                    </details>
                </div>
            `;

            const firstDetails = chat.querySelector('[mesid="1"] .mes_reasoning_details');
            const secondDetails = chat.querySelector('[mesid="2"] .mes_reasoning_details');
            if (!firstDetails || !secondDetails) {
                throw new Error('Missing reasoning blocks');
            }

            const before = {
                first: getComputedStyle(firstDetails).display,
                second: getComputedStyle(secondDetails).display,
            };

            const textarea = document.createElement('textarea');
            textarea.className = 'reasoning_edit_textarea';
            textarea.value = ' ';
            firstDetails.querySelector('.mes_reasoning').before(textarea);

            const after = {
                first: getComputedStyle(firstDetails).display,
                second: getComputedStyle(secondDetails).display,
                textarea: getComputedStyle(textarea).display,
            };

            return { before, after };
        });

        expect(result.before.first).toBe('none');
        expect(result.before.second).toBe('none');
        expect(result.after.first).not.toBe('none');
        expect(result.after.second).toBe('none');
        expect(result.after.textarea).not.toBe('none');
    });

    test('hides add reasoning button while hidden-like reasoning is being edited', async ({ page }) => {
        const addReasoningDisplay = await page.evaluate(() => {
            const chat = document.getElementById('chat');
            if (!chat) {
                throw new Error('Missing #chat container');
            }

            chat.removeAttribute('data-show-hidden-reasoning');
            chat.innerHTML = `
                <div class="mes reasoning" mesid="1" data-reasoning-state="done">
                    <div class="mes_block">
                        <div class="mes_edit_buttons" style="display: inline-flex;">
                            <button class="mes_edit_add_reasoning menu_button">Add reasoning</button>
                        </div>
                        <details class="mes_reasoning_details" data-has-content="false" open>
                            <summary class="mes_reasoning_summary">
                                <div class="mes_reasoning_header">
                                    <span class="mes_reasoning_header_title">Thought for some time</span>
                                </div>
                            </summary>
                            <div class="mes_reasoning_actions">
                                <button class="mes_button edit_button mes_reasoning_edit">Edit</button>
                            </div>
                            <textarea class="reasoning_edit_textarea">\n</textarea>
                            <div class="mes_reasoning"></div>
                        </details>
                    </div>
                </div>
            `;

            const addReasoning = chat.querySelector('.mes_edit_add_reasoning');
            if (!addReasoning) {
                throw new Error('Missing add reasoning button');
            }

            return getComputedStyle(addReasoning).display;
        });

        expect(addReasoningDisplay).toBe('none');
    });

    test('does not create duplicate reasoning editors when add is clicked repeatedly', async ({ page }) => {
        await showMessage(
            page,
            `
                <div class="mes reasoning" mesid="0" data-reasoning-state="done">
                    <div class="mes_block">
                        <div class="mes_edit_buttons" style="display: inline-flex;">
                            <div class="mes_edit_add_reasoning menu_button">Add reasoning</div>
                        </div>
                        <details class="mes_reasoning_details" data-has-content="false">
                            <summary class="mes_reasoning_summary">
                                <div class="mes_reasoning_header">
                                    <span class="mes_reasoning_header_title">Thought for some time</span>
                                </div>
                                <div class="mes_reasoning_actions">
                                    <div class="mes_button edit_button mes_reasoning_edit">Edit</div>
                                </div>
                            </summary>
                            <div class="mes_reasoning"></div>
                        </details>
                    </div>
                </div>
            `,
            { message: WHITESPACE_REASONING_MESSAGE, showHidden: false },
        );
        const chat = page.locator('#chat');
        const addReasoning = chat.locator('.mes_edit_add_reasoning');
        const textareas = chat.locator('.reasoning_edit_textarea');

        await addReasoning.evaluate((/** @type {HTMLElement} */ button) => {
            button.click();
            button.click();
        });

        await expect(chat.locator('.mes_reasoning_details')).toHaveJSProperty('open', true);
        await expect(addReasoning).toHaveCSS('display', 'none');
        await expect(textareas).toHaveCount(1);
        await expect(textareas).toHaveValue('\n');
    });

    test('close all collapses stale open hidden-like reasoning details', async ({ page }) => {
        const before = await page.evaluate(() => {
            const chat = document.getElementById('chat');
            chat.setAttribute('data-show-hidden-reasoning', 'true');
            chat.innerHTML = `
                <button class="mes_reasoning_close_all">Close all</button>
                <div class="mes reasoning" mesid="0">
                    <details class="mes_reasoning_details" data-has-content="false" open>
                        <summary class="mes_reasoning_summary">
                            <div class="mes_reasoning_header">
                                <span class="mes_reasoning_header_title">Thought for some time</span>
                            </div>
                        </summary>
                        <div class="mes_reasoning"></div>
                    </details>
                </div>
                <div class="mes reasoning" mesid="1">
                    <details class="mes_reasoning_details" data-has-content="true" open>
                        <summary class="mes_reasoning_summary">
                            <div class="mes_reasoning_header">
                                <span class="mes_reasoning_header_title">Thought for some time</span>
                            </div>
                        </summary>
                        <div class="mes_reasoning">visible reasoning</div>
                    </details>
                </div>
            `;

            return {
                hiddenOpen: /** @type {HTMLDetailsElement} */ (chat.querySelector('[mesid="0"] .mes_reasoning_details'))
                    .open,
                visibleOpen: /** @type {HTMLDetailsElement} */ (
                    chat.querySelector('[mesid="1"] .mes_reasoning_details')
                ).open,
            };
        });
        const chat = page.locator('#chat');

        await click(chat.locator('.mes_reasoning_close_all'));

        expect(before.hiddenOpen).toBe(true);
        expect(before.visibleOpen).toBe(true);
        await expect(chat.locator('[mesid="0"] .mes_reasoning_details')).toHaveJSProperty('open', false);
        await expect(chat.locator('[mesid="1"] .mes_reasoning_details')).toHaveJSProperty('open', false);
    });

    test('collapses whitespace-only reasoning after confirming edit with show hidden enabled', async ({ page }) => {
        await showMessage(page, createEditableReasoningMessageHtml(), {
            message: WHITESPACE_REASONING_MESSAGE,
            showHidden: true,
        });
        const chat = page.locator('#chat');
        const details = chat.locator('.mes_reasoning_details');
        const textareas = chat.locator('.reasoning_edit_textarea');

        await click(chat.locator('.mes_edit_add_reasoning'));

        await expect(details).toHaveJSProperty('open', true);
        await expect(textareas).toHaveCount(1);
        await expect(textareas).toHaveValue('\n');

        await click(chat.locator('.mes_reasoning_edit_done'));

        await expect(textareas).toHaveCount(0);
        await expect(details).toHaveJSProperty('open', false);
    });

    test('collapses whitespace-only reasoning after canceling edit with show hidden enabled', async ({ page }) => {
        await showMessage(page, createEditableReasoningMessageHtml(), {
            message: WHITESPACE_REASONING_MESSAGE,
            showHidden: true,
        });
        const chat = page.locator('#chat');
        const details = chat.locator('.mes_reasoning_details');
        const textareas = chat.locator('.reasoning_edit_textarea');

        await click(chat.locator('.mes_edit_add_reasoning'));

        await expect(details).toHaveJSProperty('open', true);
        await expect(textareas).toHaveCount(1);

        await click(chat.locator('.mes_reasoning_edit_cancel'));

        await expect(textareas).toHaveCount(0);
        await expect(details).toHaveJSProperty('open', false);
    });

    for (const { action, button, newText, messageAfter } of [
        { action: 'confirming', button: '.mes_edit_done', newText: 'Foo edited', messageAfter: 'Foo edited' },
        { action: 'canceling', button: '.mes_edit_cancel', newText: 'Foo should cancel', messageAfter: 'Foo' },
    ]) {
        test(`collapses whitespace-only reasoning after ${action} message edit with reasoning edit open`, async ({
            page,
        }) => {
            await showMessage(
                page,
                createEditableReasoningMessageHtml({
                    includeMessageContainers: true,
                    includeMessageEditControls: true,
                }),
                { message: WHITESPACE_REASONING_MESSAGE, showHidden: true },
            );
            const chat = page.locator('#chat');
            const details = chat.locator('.mes_reasoning_details');
            const reasoningTextareas = chat.locator('.reasoning_edit_textarea');
            const messageTextareas = chat.locator('#curEditTextarea');

            await click(chat.locator('.mes_edit_add_reasoning'));
            await expect(reasoningTextareas).toHaveCount(1);
            await page.evaluate(async (newText) => {
                const { messageEdit } = await import('/script.js');
                await messageEdit(0);
                const editTextarea = /** @type {HTMLTextAreaElement} */ (
                    document.querySelector('#chat #curEditTextarea')
                );
                if (editTextarea) {
                    editTextarea.value = newText;
                }
            }, newText);

            await expect(details).toHaveJSProperty('open', true);
            await expect(reasoningTextareas).toHaveCount(1);
            await expect(messageTextareas).toHaveCount(1);

            await click(chat.locator(button));

            await expect(reasoningTextareas).toHaveCount(0);
            await expect(messageTextareas).toHaveCount(0);
            await expect(details).toHaveJSProperty('open', false);
            const message = () => page.evaluate(() => window.SillyTavern.getContext().chat[0]);
            await expect.poll(async () => (await message()).mes).toBe(messageAfter);
            await expect.poll(async () => (await message()).extra.reasoning).toBe('\n');
        });
    }

    test('keeps whitespace-only reasoning collapsed when auto-expand is enabled', async ({ page }) => {
        const result = await page.evaluate(
            async (messageHtml) => {
                const [reasoningModule, powerUserModule] = await Promise.all([
                    import('/scripts/reasoning.js'),
                    import('/scripts/power-user.js'),
                ]);

                const context = window.SillyTavern.getContext();
                const chat = document.getElementById('chat');
                if (!chat) {
                    throw new Error('Missing #chat container');
                }

                context.chat.length = 0;
                context.chat.push({
                    extra: { reasoning: '\n' },
                    name: 'Ilo',
                    mes: 'Foo',
                    gen_started: '2025-01-01T00:00:00.000Z',
                });
                chat.setAttribute('data-show-hidden-reasoning', 'true');
                chat.innerHTML = messageHtml;

                const previousAutoExpand = powerUserModule.power_user.reasoning.auto_expand;
                powerUserModule.power_user.reasoning.auto_expand = true;
                try {
                    reasoningModule.updateReasoningUI(/** @type {HTMLElement} */ (chat.querySelector('.mes')));
                } finally {
                    powerUserModule.power_user.reasoning.auto_expand = previousAutoExpand;
                }

                const details = /** @type {HTMLDetailsElement} */ (chat.querySelector('.mes_reasoning_details'));
                return {
                    detailsOpen: details?.open,
                    hasContent: details?.getAttribute('data-has-content'),
                };
            },
            createEditableReasoningMessageHtml({ detailsAttributes: '' }),
        );

        expect(result.hasContent).toBeNull();
        expect(result.detailsOpen).toBe(false);
    });

    test('treats whitespace-only reasoning as hidden-like when trim spaces is disabled', async ({ page }) => {
        const result = await page.evaluate(
            async (messageHtml) => {
                const [reasoningModule, powerUserModule] = await Promise.all([
                    import('/scripts/reasoning.js'),
                    import('/scripts/power-user.js'),
                ]);

                const context = window.SillyTavern.getContext();
                const chat = document.getElementById('chat');
                if (!chat) {
                    throw new Error('Missing #chat container');
                }

                context.chat.length = 0;
                context.chat.push({
                    extra: { reasoning: '\n' },
                    name: 'Ilo',
                    mes: 'Foo',
                    gen_started: '2025-01-01T00:00:00.000Z',
                });
                chat.removeAttribute('data-show-hidden-reasoning');
                chat.innerHTML = messageHtml;

                const previousTrimSpaces = powerUserModule.power_user.trim_spaces;
                try {
                    powerUserModule.power_user.trim_spaces = false;
                    reasoningModule.updateReasoningUI(/** @type {HTMLElement} */ (chat.querySelector('.mes')));
                } finally {
                    powerUserModule.power_user.trim_spaces = previousTrimSpaces;
                }

                const details = /** @type {HTMLDetailsElement} */ (chat.querySelector('.mes_reasoning_details'));
                return { beforeAddDisplay: details ? getComputedStyle(details).display : null };
            },
            createEditableReasoningMessageHtml({ detailsAttributes: '' }),
        );
        const chat = page.locator('#chat');
        const details = chat.locator('.mes_reasoning_details');
        const textareas = chat.locator('.reasoning_edit_textarea');

        await click(chat.locator('.mes_edit_add_reasoning'));

        await expect(details).not.toHaveAttribute('data-has-content');
        expect(result.beforeAddDisplay).toBe('none');
        await expect(details).not.toHaveCSS('display', 'none');
        await expect(details).toHaveJSProperty('open', true);
        await expect(textareas).toHaveCount(1);
        await expect(textareas).toHaveValue('\n');
    });

    test('does not expand whitespace-only reasoning through slash commands', async ({ page }) => {
        const result = await page.evaluate(async (messageHtml) => {
            const slashCommandsModule = await import('/scripts/slash-commands.js');

            const context = window.SillyTavern.getContext();
            const chat = document.getElementById('chat');
            if (!chat) {
                throw new Error('Missing #chat container');
            }

            context.chat.length = 0;
            context.chat.push({ extra: { reasoning: '\n' }, name: 'Ilo', mes: 'Foo' });
            chat.setAttribute('data-show-hidden-reasoning', 'true');
            chat.innerHTML = messageHtml;

            const details = /** @type {HTMLDetailsElement} */ (chat.querySelector('.mes_reasoning_details'));
            await slashCommandsModule.executeSlashCommandsWithOptions('/reasoning-expand 0');
            const afterExpand = details?.open;
            await slashCommandsModule.executeSlashCommandsWithOptions('/reasoning-toggle 0');
            const afterToggle = details?.open;

            return {
                afterExpand,
                afterToggle,
                hasContent: details?.getAttribute('data-has-content'),
            };
        }, createEditableReasoningMessageHtml());

        expect(result.hasContent).toBe('false');
        expect(result.afterExpand).toBe(false);
        expect(result.afterToggle).toBe(false);
    });

    test('expands visible reasoning through slash commands', async ({ page }) => {
        const result = await page.evaluate(
            async (messageHtml) => {
                const slashCommandsModule = await import('/scripts/slash-commands.js');

                const context = window.SillyTavern.getContext();
                const chat = document.getElementById('chat');
                if (!chat) {
                    throw new Error('Missing #chat container');
                }

                context.chat.length = 0;
                context.chat.push({ extra: { reasoning: 'visible reasoning' }, name: 'Ilo', mes: 'Foo' });
                chat.innerHTML = messageHtml;

                const details = /** @type {HTMLDetailsElement} */ (chat.querySelector('.mes_reasoning_details'));
                await slashCommandsModule.executeSlashCommandsWithOptions('/reasoning-expand 0');
                const afterExpand = details?.open;
                await slashCommandsModule.executeSlashCommandsWithOptions('/reasoning-toggle 0');
                const afterToggleClosed = details?.open;
                await slashCommandsModule.executeSlashCommandsWithOptions('/reasoning-toggle 0');
                const afterToggleOpen = details?.open;

                return {
                    afterExpand,
                    afterToggleClosed,
                    afterToggleOpen,
                    hasContent: details?.getAttribute('data-has-content'),
                };
            },
            createEditableReasoningMessageHtml({ detailsAttributes: 'data-has-content="true"' }),
        );

        expect(result.hasContent).toBe('true');
        expect(result.afterExpand).toBe(true);
        expect(result.afterToggleClosed).toBe(false);
        expect(result.afterToggleOpen).toBe(true);
    });

    test('keeps reasoning expanded after changing whitespace-only reasoning to visible content', async ({ page }) => {
        const { details, textareas } = await replaceWhitespaceReasoning(page, 'visible reasoning');

        await expect(textareas).toHaveCount(0);
        await expect(details).toHaveAttribute('data-has-content', 'true');
        await expect(details).toHaveJSProperty('open', true);
        await expect(details.locator('.mes_reasoning')).toContainText('visible reasoning');
    });

    test('collapses reasoning after changing whitespace-only reasoning to different whitespace', async ({ page }) => {
        const { details, textareas } = await replaceWhitespaceReasoning(page, '   ');

        await expect(textareas).toHaveCount(0);
        await expect(details).not.toHaveAttribute('data-has-content');
        await expect(details).toHaveJSProperty('open', false);
    });
});
