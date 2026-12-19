import { test, expect, openApp } from '../util/e2e-fixtures.js';

/**
 * Translate Input replaces the draft with its translation, but only with a translation it can use and only if the
 * draft is still the one it translated. Otherwise the draft stays as it is and a toast says why.
 */

const ENDPOINT = '**/api/translate/libre';

test.describe('Translate Input', () => {
    test.beforeEach(async ({ page, server }) => {
        server.changeSettings((settings) => {
            settings.power_user.auto_connect = false;
            settings.extension_settings.translate = {
                provider: 'libre',
                auto_mode: 'none',
                target_language: 'fr',
                internal_language: 'en',
            };
        });
        await openApp(page);
        await page.locator('#translate_input_message').waitFor({ state: 'attached' });
    });

    /**
     * Types a draft and clicks Translate Input.
     * @param {import('@playwright/test').Page} page
     * @param {string} draft
     */
    async function translateDraft(page, draft) {
        await page.locator('#send_textarea').fill(draft);
        await page.locator('#translate_input_message').dispatchEvent('click');
    }

    test('replaces the draft with its translation', async ({ page }) => {
        await page.route(ENDPOINT, (route) => route.fulfill({ status: 200, body: 'Hello!' }));
        await page.locator('#send_textarea').fill('Bonjour !');
        // The app hears of the new text through an input event, as if it had been typed.
        const inputValue = page.evaluate(() => {
            const textarea = /** @type {HTMLTextAreaElement} */ (document.getElementById('send_textarea'));
            return new Promise((resolve) => textarea.addEventListener('input', () => resolve(textarea.value)));
        });
        await page.locator('#translate_input_message').dispatchEvent('click');

        expect(await inputValue).toBe('Hello!');
        await expect(page.locator('#toast-container .toast-info')).toHaveCount(0);
        await expect(page.locator('#toast-container .toast-warning, #toast-container .toast-error')).toHaveCount(0);
    });

    test('keeps the draft when the translation fails', async ({ page }) => {
        // No LibreTranslate URL is set, so the server answers 400.
        await translateDraft(page, 'Bonjour, mon brouillon');

        await expect(page.locator('#toast-container .toast-error')).toHaveCount(1);
        await expect(page.locator('#toast-container .toast-info')).toHaveCount(0);
        await expect(page.locator('#toast-container .toast-warning')).toHaveCount(0);
        await expect(page.locator('#send_textarea')).toHaveValue('Bonjour, mon brouillon');
    });

    // A draft with an image is translated in parts, around the image.
    for (const { name, draft, replies } of [
        { name: 'empty', draft: 'Bonjour, mon brouillon', replies: [''] },
        { name: 'only spaces', draft: 'Bonjour', replies: ['   '] },
        { name: 'empty around an image', draft: 'Bonjour ![Mira](/characters/Mira.png)Bonsoir', replies: ['', ''] },
        {
            name: 'empty for one part of it',
            draft: 'Bonjour ![Mira](/characters/Mira.png)Bonsoir',
            replies: ['Hello ', ''],
        },
    ]) {
        test(`keeps the draft when the translation is ${name}`, async ({ page }) => {
            let request = 0;
            await page.route(ENDPOINT, (route) => route.fulfill({ status: 200, body: replies[request++] }));

            await translateDraft(page, draft);

            await expect(page.locator('#toast-container .toast-error')).toHaveText(/empty/);
            await expect(page.locator('#toast-container .toast-info')).toHaveCount(0);
            await expect(page.locator('#send_textarea')).toHaveValue(draft);
        });
    }

    // DeepLX sends a long draft in parts of at most 1,500 characters: this one in two.
    const LONG_DRAFT = 'Bonjour, comment allez-vous ? '.repeat(60) + 'Bonne soirée.';

    /**
     * Switches Translate Input to DeepLX and answers each part of a long draft in turn, with 500 for `null`.
     * @param {import('@playwright/test').Page} page
     * @param {(string|null)[]} replies
     */
    async function answerLongDraft(page, replies) {
        await page.locator('#translation_provider').evaluate((select) => {
            /** @type {HTMLSelectElement} */ (select).value = 'deeplx';
            select.dispatchEvent(new Event('change'));
        });
        let request = 0;
        await page.route('**/api/translate/deeplx', (route) => {
            const reply = replies[request++];
            return route.fulfill({ status: reply === null ? 500 : 200, body: reply ?? 'Internal Server Error' });
        });
    }

    test('replaces a long draft with the translation of all its parts', async ({ page }) => {
        await answerLongDraft(page, ['Hello ', 'Good evening']);

        await translateDraft(page, LONG_DRAFT);

        await expect(page.locator('#send_textarea')).toHaveValue('Hello Good evening');
        await expect(page.locator('#toast-container .toast-warning, #toast-container .toast-error')).toHaveCount(0);
    });

    for (const { name, replies } of [
        { name: 'empty for its first part', replies: ['', 'Good evening'] },
        { name: 'only spaces for a later part', replies: ['Hello ', '   '] },
        { name: 'failed for a later part', replies: ['Hello ', null] },
    ]) {
        test(`keeps a long draft when the translation is ${name}`, async ({ page }) => {
            await answerLongDraft(page, replies);

            await translateDraft(page, LONG_DRAFT);

            await expect(page.locator('#toast-container .toast-error')).toHaveCount(1);
            await expect(page.locator('#toast-container .toast-info')).toHaveCount(0);
            await expect(page.locator('#send_textarea')).toHaveValue(LONG_DRAFT);
        });
    }

    test('keeps a draft changed while it was being translated', async ({ page }) => {
        /** @type {(value?: unknown) => void} */
        let answer = () => {};
        const answered = new Promise((resolve) => (answer = resolve));
        await page.route(ENDPOINT, async (route) => {
            await answered;
            await route.fulfill({ status: 200, body: 'Hello!' });
        });
        const requested = page.waitForRequest((request) => request.url().endsWith('/api/translate/libre'));

        await translateDraft(page, 'Bonjour');
        await requested;
        await page.locator('#send_textarea').fill('Bonjour, et une ligne de plus');
        answer();

        await expect(page.locator('#toast-container .toast-warning')).toHaveText(/changed/);
        await expect(page.locator('#toast-container .toast-info')).toHaveCount(0);
        await expect(page.locator('#send_textarea')).toHaveValue('Bonjour, et une ligne de plus');
    });
});
