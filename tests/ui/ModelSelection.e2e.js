import { test, expect, openApp } from '../util/e2e-fixtures.js';

/** @param {import('@playwright/test').Page} page @param {string} command */
function run(page, command) {
    return page.evaluate(async (command) => {
        const { executeSlashCommandsWithOptions } = await import('/scripts/slash-commands.js');
        return (await executeSlashCommandsWithOptions(command)).pipe;
    }, command);
}

/** @param {import('@playwright/test').Page} page @param {string} source @param {object[]} data */
async function connect(page, source, data) {
    await page.route('**/api/backends/chat-completions/status', (route) => route.fulfill({ json: { data } }));
    await openApp(page);
    await page.locator('#api_key_' + source).evaluate((input) => {
        input.setAttribute('value', 'test');
    });
    await page.locator('#api_button_openai').dispatchEvent('click');
}

test('offline model commands match IDs, labels and typos, and profiles restore the selection and context limit', async ({
    page,
    server,
}) => {
    server.changeSettings((s) => {
        s.auto_connect = false;
        s.oai_settings.chat_completion_source = 'openai';
        s.oai_settings.max_context_unlocked = false;
    });
    await openApp(page);
    const context = page.locator('#openai_max_context');
    expect(await run(page, '/model GPT-4O')).toBe('gpt-4o');
    expect(await run(page, '/model GPT-4 (deprecated)')).toBe('gpt-4');
    await expect(context).toHaveAttribute('max', '8191');
    expect(await run(page, '/profile-create Draft')).toBe('Draft');
    expect(await run(page, '/model gpt-6-astraa')).toBe('gpt-6-astra');
    await expect(context).toHaveAttribute('max', '1050000');
    expect(await run(page, '/profile timeout=0 Draft')).toBe('Draft');
    expect(await run(page, '/model')).toBe('gpt-4');
    await expect(page.locator('#model_openai_select')).toHaveValue('gpt-4');
    await expect(context).toHaveAttribute('max', '8191');
    await page.locator('#model_openai_select').selectOption('gpt-4o', { force: true });
    expect(await run(page, '/profile-update')).toBe('Draft');
    expect(JSON.parse(String(await run(page, '/profile-get Draft'))).model).toBe('gpt-4o');
});

test('a custom model can be any text even without a model list', async ({ page, server }) => {
    server.changeSettings((s) => {
        s.auto_connect = false;
        s.oai_settings.chat_completion_source = 'custom';
    });
    await openApp(page);
    const model = 'local/My Model:Q4';
    expect(await run(page, '/model ' + model)).toBe(model);
    await expect(page.locator('#custom_model_id')).toHaveValue(model);
    await run(page, '/profile-create Local');
    await run(page, '/model other');
    await run(page, '/profile timeout=0 Local');
    expect(await run(page, '/model')).toBe(model);
});

test('OpenRouter keeps the website setting in profiles and sends no model ID', async ({ page, server }) => {
    server.changeSettings((s) => {
        s.auto_connect = false;
        s.oai_settings.chat_completion_source = 'openrouter';
        s.oai_settings.openrouter_model = 'vendor/small';
    });
    await connect(page, 'openrouter', [{ id: 'vendor/small', name: 'Small', context_length: 16384 }]);
    await expect(page.locator('#model_openrouter_select')).toHaveValue('vendor/small');
    await expect(page.locator('#openai_max_context')).toHaveAttribute('max', '16384');
    expect(await run(page, '/model Use OpenRouter website setting')).toBe('OR_Website');
    await run(page, '/profile-create Website');
    expect(JSON.parse(String(await run(page, '/profile-get Website'))).model).toBe('OR_Website');
    expect(await page.evaluate(async () => (await import('/scripts/openai.js')).getChatCompletionModel())).toBeNull();
});

test('Azure detects the model behind a deployment without renaming it', async ({ page, server }) => {
    server.changeSettings((s) => {
        s.auto_connect = false;
        Object.assign(s.oai_settings, {
            chat_completion_source: 'azure_openai',
            azure_base_url: 'https://test.example.com',
            azure_deployment_name: 'production',
        });
    });
    await connect(page, 'azure_openai', [{ id: 'gpt-4o' }]);
    await expect(page.locator('#azure_openai_model')).toHaveValue('gpt-4o');
    await expect(page.locator('#azure_deployment_name')).toHaveValue('production');
    expect(await page.evaluate(async () => (await import('/scripts/openai.js')).getChatCompletionModel())).toBe(
        'gpt-4o',
    );
});

test('a stale saved Groq ID falls back to the first live model and uses its advertised context', async ({
    page,
    server,
}) => {
    server.changeSettings((s) => {
        s.auto_connect = false;
        Object.assign(s.oai_settings, {
            chat_completion_source: 'groq',
            groq_model: 'gone',
            max_context_unlocked: false,
        });
    });
    await connect(page, 'groq', [
        { id: 'z', context_window: 65536 },
        { id: 'a', context_window: 8192 },
    ]);
    await expect(page.locator('#model_groq_select')).toHaveValue('a');
    expect(await run(page, '/model')).toBe('a');
    await expect(page.locator('#openai_max_context')).toHaveAttribute('max', '8192');
    expect(await run(page, '/model z')).toBe('z');
    await expect(page.locator('#openai_max_context')).toHaveAttribute('max', '65536');
});
