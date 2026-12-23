import { test, expect, openApp } from '../util/e2e-fixtures.ts';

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
    await page.locator('#API-status-top').click();
    await page.locator('#model_openai_select').selectOption('gpt-4o');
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

test('OpenRouter saves the website choice and sends null even with an explicit model active', async ({
    page,
    server,
}) => {
    server.changeSettings((s) => {
        s.auto_connect = false;
        s.oai_settings.chat_completion_source = 'openrouter';
        s.oai_settings.openrouter_model = 'vendor/small';
    });
    await page.route('**/api/openrouter/models/providers', (route) => route.fulfill({ json: [] }));
    await connect(page, 'openrouter', [{ id: 'vendor/small', name: 'Small', context_length: 16384 }]);
    await expect(page.locator('#model_openrouter_select')).toHaveValue('vendor/small');
    await expect(page.locator('#openai_max_context')).toHaveAttribute('max', '16384');
    await run(page, '/profile-create Small');
    const small = JSON.parse(String(await run(page, '/profile-get Small')));
    expect(small.model).toBe('vendor/small');
    expect(await run(page, '/model Use OpenRouter website setting')).toBe('OR_Website');
    await run(page, '/profile-create Website');
    const website = JSON.parse(String(await run(page, '/profile-get Website')));
    expect(website.model).toBe('OR_Website');
    expect(await page.evaluate(async () => (await import('/scripts/openai.js')).getChatCompletionModel())).toBeNull();

    await run(page, '/model vendor/small');
    const sent = [];
    await page.route('**/api/backends/chat-completions/generate', (route) => {
        const { model, use_fallback } = route.request().postDataJSON();
        sent.push([model, use_fallback !== undefined]);
        return route.fulfill({ json: { choices: [{ message: { content: 'ok' } }] } });
    });
    await page.evaluate(
        async (ids) => {
            const { ConnectionManagerRequestService } = await import('/scripts/extensions/shared.js');
            for (const id of ids) {
                for (const includePreset of [false, true]) {
                    await ConnectionManagerRequestService.sendRequest(id, 'test', 20, { includePreset });
                }
            }
        },
        [website.id, small.id],
    );
    expect(sent).toEqual([
        [null, false],
        [null, true],
        ['vendor/small', false],
        ['vendor/small', true],
    ]);
});

test('Azure detects the model behind a deployment without renaming it', async ({ page, server }) => {
    server.changeSettings((s) => {
        s.auto_connect = false;
        Object.assign(s.oai_settings, {
            chat_completion_source: 'azure_openai',
            azure_base_url: 'https://test.example.com',
            azure_deployment_name: 'production',
            openai_max_context: 200000,
            max_context_unlocked: false,
        });
    });
    await connect(page, 'azure_openai', [{ id: 'o3' }]);
    await expect(page.locator('#azure_openai_model')).toHaveValue('o3');
    expect(await run(page, '/model')).toBe('o3');
    expect(await run(page, '/model quiet=true gpt-4')).toBe('');
    await run(page, '/profile-create Azure');
    const profile = JSON.parse(String(await run(page, '/profile-get Azure')));
    expect(profile.model).toBe('o3');
    await expect(page.locator('#azure_deployment_name')).toHaveValue('production');
    expect(await page.evaluate(async () => (await import('/scripts/openai.js')).getChatCompletionModel())).toBe('o3');
    await page.locator('#azure_deployment_name').evaluate((input) => {
        if (input instanceof HTMLInputElement) input.value = 'staging';
        input.dispatchEvent(new Event('input'));
    });
    expect(await run(page, '/model')).toBe('');
    await page.locator('#oai_max_context_unlocked').dispatchEvent('click');
    await page.locator('#oai_max_context_unlocked').dispatchEvent('click');
    await expect(page.locator('#openai_max_context')).toHaveValue('200000');
    await page.route('**/api/backends/chat-completions/status', (route) =>
        route.fulfill({ json: { data: [{ id: 'gpt-4.1' }] } }),
    );
    await page.locator('#api_button_openai').dispatchEvent('click');
    await expect(page.locator('#azure_openai_model')).toHaveValue('gpt-4.1');
    await page.route('**/api/backends/chat-completions/generate', (route) =>
        route.fulfill({ json: { choices: [{ message: { content: 'ok' } }] } }),
    );
    for (const includePreset of [false, true]) {
        const request = page.waitForRequest('**/api/backends/chat-completions/generate');
        await page.evaluate(
            async ({ id, includePreset }) => {
                const { ConnectionManagerRequestService } = await import('/scripts/extensions/shared.js');
                await ConnectionManagerRequestService.sendRequest(id, 'test', 20, { includePreset });
            },
            { id: profile.id, includePreset },
        );
        expect((await request).postDataJSON()).toMatchObject({ azure_deployment_name: 'staging', model: 'gpt-4.1' });
    }
    await run(page, '/profile timeout=0 Azure');
    expect(await run(page, '/model')).toBe('gpt-4.1');
    await expect(page.locator('#azure_deployment_name')).toHaveValue('staging');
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
    await page.locator('#oai_max_context_unlocked').dispatchEvent('click');
    await expect(page.locator('#openai_max_context')).toHaveAttribute('max', '2000000');
    await page.locator('#oai_max_context_unlocked').dispatchEvent('click');
    await expect(page.locator('#openai_max_context')).toHaveAttribute('max', '65536');
});

test('a profile picks its own proxy’s model even when it sorts second', async ({ page, server }) => {
    const proxies = ['First', 'Second'].map((name) => ({
        name,
        url: 'https://' + name.toLowerCase() + '.invalid',
        password: '',
    }));
    server.changeSettings((s) => {
        s.auto_connect = false;
        s.proxies = proxies;
        s.selected_proxy = proxies[0];
        Object.assign(s.oai_settings, { chat_completion_source: 'mistralai', bind_preset_to_connection: false });
    });
    await page.route('**/api/backends/chat-completions/status', (route) => {
        const ids =
            route.request().postDataJSON().reverse_proxy === proxies[0].url ? ['first'] : ['second-a', 'second-z'];
        return route.fulfill({ json: { data: ids.map((id) => ({ id, capabilities: { completion_chat: true } })) } });
    });
    await openApp(page);
    await page.evaluate(async (proxies) => {
        const { accountStorage } = await import('/scripts/util/AccountStorage.js');
        const { getStringHash } = await import('/scripts/utils.js');
        for (const proxy of proxies) accountStorage.setItem('Proxy_SkipConfirm_' + getStringHash(proxy.url), 'true');
    }, proxies);
    const control = page.locator('#model_mistralai_select');
    await run(page, '/proxy Second');
    await expect(control).toHaveValue('second-a');
    await run(page, '/model second-z');
    await run(page, '/profile-create Alternate');
    await run(page, '/proxy First');
    await expect(control).toHaveValue('first');
    await run(page, '/profile timeout=0 Alternate');
    await expect(control.locator('option')).toHaveCount(2);
    expect(await run(page, '/model')).toBe('second-z');
});

test('offline Moonshot commands and slider changes preserve the saved context until status arrives', async ({
    page,
    server,
}) => {
    server.changeSettings((s) => {
        s.power_user.auto_connect = false;
        Object.assign(s.oai_settings, {
            chat_completion_source: 'moonshot',
            moonshot_model: 'kimi-k2-0711-preview',
            openai_max_context: 100000,
            max_context_unlocked: false,
        });
    });
    await page.route('**/api/backends/chat-completions/status', (route) =>
        route.fulfill({ json: { data: [{ id: 'kimi-k2-0711-preview', context_length: 128000 }] } }),
    );
    await openApp(page);
    const slider = page.locator('#openai_max_context');
    await expect(slider).toHaveValue('100000');
    await page.locator('#oai_max_context_unlocked').dispatchEvent('click');
    await expect(slider).toHaveAttribute('max', '2000000');
    await page.locator('#oai_max_context_unlocked').dispatchEvent('click');
    await run(page, '/model kimi-k2-0711-preview');
    await expect(slider).toHaveValue('100000');
    await page.locator('#api_key_moonshot').evaluate((input) => input.setAttribute('value', 'test'));
    const status = page.waitForResponse('**/api/backends/chat-completions/status');
    await page.locator('#api_button_openai').dispatchEvent('click');
    await status;
    await expect(slider).toHaveAttribute('max', '128000');
    await expect(slider).toHaveValue('100000');
});
